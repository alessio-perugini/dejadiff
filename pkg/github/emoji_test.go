package github

import "testing"

func TestEmojiText(t *testing.T) {
	const base = "https://github.githubassets.com/images/icons/emoji/"
	tests := []struct {
		name  string
		image string
		want  string
		ok    bool
	}{
		{name: "emoji", image: base + "unicode/1f43a.png?v8", want: "🐺️", ok: true},
		{name: "text by default", image: base + "unicode/270d.png?v8", want: "✍️", ok: true},
		{name: "flag", image: base + "unicode/1f1ee-1f1f9.png?v8", want: "🇮🇹", ok: true},
		{name: "sequence", image: base + "unicode/1f469-200d-1f4bb.png?v8", want: "👩‍💻", ok: true},
		{name: "GitHub's own", image: base + "octocat.png?v8"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, ok := emojiText(map[string]string{"code": tt.image})["code"]
			if got != tt.want || ok != tt.ok {
				t.Errorf("got %q (%v), want %q (%v)", got, ok, tt.want, tt.ok)
			}
		})
	}
}
