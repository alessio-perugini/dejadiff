package main

import "testing"

func TestPRQuery(t *testing.T) {
	fix := PRSummary{Number: 12, Title: "Fix the login form", Author: "alice", HeadRef: "alice/login-fix",
		Labels: []Label{{Name: "bug"}, {Name: "needs review"}}, ReviewDecision: "APPROVED", CI: "ERROR", Mergeable: "CONFLICTING"}
	docs := PRSummary{Number: 34, Title: "Docs: or how to deploy", Author: "bob", HeadRef: "docs", Draft: true,
		Labels: []Label{{Name: "docs"}}, Mergeable: "UNKNOWN", Waiting: 1}
	tests := []struct {
		query string
		want  []bool // fix, docs
	}{
		{query: "", want: []bool{true, true}},
		{query: "   ", want: []bool{true, true}},
		{query: "login", want: []bool{true, false}},
		{query: "LOGIN", want: []bool{true, false}},
		{query: "#34", want: []bool{false, true}},
		{query: "bob", want: []bool{false, true}},
		{query: "fix form", want: []bool{true, false}},
		{query: "form fix", want: []bool{true, false}},
		{query: `"form fix"`, want: []bool{false, false}},
		{query: `"login form"`, want: []bool{true, false}},
		{query: "login AND deploy", want: []bool{false, false}},
		{query: "login OR deploy", want: []bool{true, true}},
		{query: "login or deploy", want: []bool{false, false}},
		{query: `"OR"`, want: []bool{true, true}},
		{query: "NOT login", want: []bool{false, true}},
		{query: "-login", want: []bool{false, true}},
		{query: "NOT NOT login", want: []bool{true, false}},
		{query: "login-fix", want: []bool{true, false}},
		{query: "alice OR bob NOT docs", want: []bool{true, false}},
		{query: "(alice OR bob) -docs", want: []bool{true, false}},
		{query: "NOT (alice OR bob)", want: []bool{false, false}},
		{query: "-(login OR deploy) OR #12", want: []bool{true, false}},
		{query: "label:bug", want: []bool{true, false}},
		{query: "label:BUG", want: []bool{true, false}},
		{query: "label:bu", want: []bool{false, false}},
		{query: `label:"needs review"`, want: []bool{true, false}},
		{query: "-label:docs", want: []bool{true, false}},
		{query: "author:bob", want: []bool{false, true}},
		{query: "author:bo", want: []bool{false, false}},
		{query: "branch:login", want: []bool{true, false}},
		{query: "title:alice", want: []bool{false, false}},
		{query: "is:draft", want: []bool{false, true}},
		{query: "is:ready", want: []bool{true, false}},
		{query: "is:draft OR label:bug", want: []bool{true, true}},
		{query: "review:approved", want: []bool{true, false}},
		{query: "review:APPROVED", want: []bool{true, false}},
		{query: "review:changes_requested", want: []bool{false, false}},
		{query: "review:none", want: []bool{false, true}},
		{query: "review:maybe", want: []bool{false, false}},
		{query: "checks:failing", want: []bool{true, false}},
		{query: "checks:passing", want: []bool{false, false}},
		{query: "checks:none", want: []bool{false, true}},
		{query: "is:conflicting", want: []bool{true, false}},
		{query: "-is:conflicting", want: []bool{false, true}},
		{query: "is:waiting", want: []bool{false, true}},
		{query: "docs:", want: []bool{false, true}},
		{query: "docs: or", want: []bool{false, true}},
		{query: "unknown:x", want: []bool{false, false}},
		{query: "(login", want: []bool{true, false}},
		{query: "login)", want: []bool{true, false}},
		{query: ") (", want: []bool{true, true}},
		{query: "login OR", want: []bool{true, false}},
		{query: "OR login", want: []bool{true, false}},
		{query: "AND", want: []bool{true, true}},
		{query: "NOT", want: []bool{true, true}},
		{query: "NOT OR login", want: []bool{true, false}},
		{query: "login AND", want: []bool{true, false}},
		{query: "NOT )", want: []bool{true, true}},
		{query: "( )", want: []bool{true, true}},
		{query: "-", want: []bool{true, false}},
		{query: `"unclosed`, want: []bool{false, false}},
	}
	for _, tt := range tests {
		t.Run(tt.query, func(t *testing.T) {
			q := parsePRQuery(tt.query)
			for i, sum := range []PRSummary{fix, docs} {
				got := q == nil || q(newPRText(sum))
				if got != tt.want[i] {
					t.Errorf("#%d: got %t, want %t", sum.Number, got, tt.want[i])
				}
			}
		})
	}
}
