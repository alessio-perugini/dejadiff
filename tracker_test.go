package main

import (
	"context"
	"reflect"
	"testing"
)

func TestParsePRRef(t *testing.T) {
	tests := []struct {
		in      string
		want    PRRef
		wantErr bool
	}{
		{in: "https://github.com/fiskaly/meta/pull/123", want: PRRef{"fiskaly", "meta", 123}},
		{in: "https://github.com/fiskaly/meta/pull/123/files#diff-abc", want: PRRef{"fiskaly", "meta", 123}},
		{in: "github.com/fiskaly/meta/pull/7", want: PRRef{"fiskaly", "meta", 7}},
		{in: " fiskaly/meta#42 ", want: PRRef{"fiskaly", "meta", 42}},
		{in: "fiskaly/my.repo-x/pull/1", want: PRRef{"fiskaly", "my.repo-x", 1}},
		{in: "https://github.com/fiskaly/meta/issues/1", wantErr: true},
		{in: "../meta#1", wantErr: true},
		{in: "fiskaly/meta#0", wantErr: true},
		{in: "", wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.in, func(t *testing.T) {
			got, err := ParsePRRef(tt.in)
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tt.wantErr)
			}
			if got != tt.want {
				t.Errorf("got %+v, want %+v", got, tt.want)
			}
		})
	}
}

func TestHeadSequence(t *testing.T) {
	type seed struct {
		SHA    string
		Forced bool
	}
	tests := []struct {
		name   string
		pushes []ForcePush
		head   string
		want   []seed
	}{
		{
			name: "no force push",
			head: "a",
			want: []seed{{"a", false}},
		},
		{
			name:   "one force push",
			pushes: []ForcePush{{Before: "a", After: "b"}},
			head:   "b",
			want:   []seed{{"a", false}, {"b", true}},
		},
		{
			name:   "normal push after a force push",
			pushes: []ForcePush{{Before: "a", After: "b"}},
			head:   "c",
			want:   []seed{{"a", false}, {"b", true}, {"c", false}},
		},
		{
			name:   "consecutive force pushes",
			pushes: []ForcePush{{Before: "a", After: "b"}, {Before: "b", After: "c"}},
			head:   "c",
			want:   []seed{{"a", false}, {"b", true}, {"c", true}},
		},
		{
			name:   "normal push between force pushes",
			pushes: []ForcePush{{Before: "a", After: "b"}, {Before: "c", After: "d"}},
			head:   "d",
			want:   []seed{{"a", false}, {"b", true}, {"c", false}, {"d", true}},
		},
		{
			name:   "overwritten commit garbage collected",
			pushes: []ForcePush{{Before: "", After: "b"}},
			head:   "b",
			want:   []seed{{"b", true}},
		},
		{
			name:   "force push back to an earlier head",
			pushes: []ForcePush{{Before: "a", After: "b"}, {Before: "b", After: "a"}},
			head:   "a",
			want:   []seed{{"a", false}, {"b", true}, {"a", true}},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var got []seed
			for _, s := range headSequence(tt.pushes, tt.head) {
				got = append(got, seed{s.SHA, s.Push != nil})
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %v, want %v", got, tt.want)
			}
		})
	}
}

func TestBuildRevisions(t *testing.T) {
	g := newTestRepo(t)
	base := g.commit(map[string]string{"f": "a\nb\nc\n"})
	r1 := g.commit(map[string]string{"f": "a\nB\nc\n"})
	r2 := g.commit(map[string]string{"g": "new\n"})
	g.checkout(base)
	upstream := g.commit(map[string]string{"h": "upstream\n"})
	g.commit(map[string]string{"f": "a\nB\nc\n"})
	r3 := g.commit(map[string]string{"g": "new, amended\n"})

	seeds := headSequence([]ForcePush{{Before: r2, After: r3, Actor: "alice"}}, r3)
	revs, err := buildRevisions(context.Background(), g.repo, []string{upstream}, append([]revSeed{{SHA: r1}}, seeds...), nil)
	if err != nil {
		t.Fatal(err)
	}

	type summary struct {
		SHA, Base, Kind, Actor string
		Rebased                bool
		Commits                int
		Stat                   Stat
	}
	var got []summary
	for _, r := range revs {
		got = append(got, summary{r.SHA, r.Base, r.Kind, r.Actor, r.Rebased, len(r.Commits), r.Stat})
	}
	want := []summary{
		{r1, base, KindInitial, "", false, 1, Stat{Files: 1, Additions: 1, Deletions: 1}},
		{r2, base, KindPush, "", false, 2, Stat{Files: 2, Additions: 2, Deletions: 1}},
		{r3, upstream, KindForcePush, "alice", true, 2, Stat{Files: 2, Additions: 2, Deletions: 1}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got  %+v\nwant %+v", got, want)
	}
}

func TestForkPoint(t *testing.T) {
	g := newTestRepo(t)
	master := g.commit(map[string]string{"f": "f\n"})
	parentV1 := g.commit(map[string]string{"p": "parent v1\n"})
	childV1 := g.commit(map[string]string{"c": "child\n"})
	containsChild := g.commit(map[string]string{"x": "merged on top of the child\n"})
	g.checkout(master)
	parentV2 := g.commit(map[string]string{"p": "parent v2\n"})
	childV2 := g.commit(map[string]string{"c": "child\n"})

	tests := []struct {
		name  string
		sha   string
		bases []string
		want  string
	}{
		{name: "revision on the current base tip", sha: childV2, bases: []string{parentV2, parentV1}, want: parentV2},
		{name: "old revision on a force-pushed base", sha: childV1, bases: []string{parentV2, parentV1}, want: parentV1},
		{name: "old base tip unknown", sha: childV1, bases: []string{parentV2}, want: master},
		{name: "old base tip containing the revision", sha: childV1, bases: []string{parentV2, containsChild}, want: master},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := forkPoint(context.Background(), g.repo, tt.sha, tt.bases)
			if err != nil {
				t.Fatal(err)
			}
			if got != tt.want {
				t.Errorf("got %s, want %s", got, tt.want)
			}
		})
	}
}
