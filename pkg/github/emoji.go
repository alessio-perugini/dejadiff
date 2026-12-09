package github

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
)

const emojisURL = "https://api.github.com/emojis"

// emojiImageRe reads the code points out of a GitHub emoji image URL, like
// .../emoji/unicode/1f1ee-1f1f9.png?v8 for :it:.
var emojiImageRe = regexp.MustCompile(`/unicode/([0-9a-f]{1,6}(?:-[0-9a-f]{1,6})*)\.png`)

// Emojis maps GitHub's :emoji: codes, which label names use, to their text.
func (g *GitHub) Emojis(ctx context.Context) (map[string]string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, emojisURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "bearer "+g.token)
	resp, err := g.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("github: %s: %s", resp.Status, strings.TrimSpace(string(msg)))
	}
	var images map[string]string
	if err := json.NewDecoder(resp.Body).Decode(&images); err != nil {
		return nil, fmt.Errorf("github: decode emojis: %w", err)
	}
	return emojiText(images), nil
}

// emojiText turns GitHub's emoji images into text. GitHub's own emoji, like
// :octocat:, have no text and are left out.
func emojiText(images map[string]string) map[string]string {
	text := make(map[string]string, len(images))
	for code, image := range images {
		m := emojiImageRe.FindStringSubmatch(image)
		if m == nil {
			continue
		}
		var b strings.Builder
		points := strings.Split(m[1], "-")
		for _, p := range points {
			r, _ := strconv.ParseInt(p, 16, 32) // the regexp lets only short hex through
			b.WriteRune(rune(r))
		}
		// A lone code point like ✍ shows as text unless asked for an emoji.
		if len(points) == 1 {
			b.WriteRune('️')
		}
		text[code] = b.String()
	}
	return text
}
