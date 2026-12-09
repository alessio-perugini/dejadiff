// Package jira links the Jira ticket keys that pull request texts name.
package jira

import (
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// jiraKeyRe matches what looks like a Jira key: a project of two letters or
// more, then a dash and the number of the ticket. Where it may start and end
// keys checks itself: the branch PROJ-1234_short_description ends it with an
// underscore, a word character to \b.
var jiraKeyRe = regexp.MustCompile(`([A-Z]{2}[A-Z0-9]*)-[0-9]+`)

// notJira are the projects of what looks like a Jira key but names a
// standard, an algorithm or a protocol, as UTF-8 or SHA-256 do. They count
// only when no list of projects is set.
var notJira = map[string]bool{
	"AES": true, "CRC": true, "CVE": true, "ECDSA": true, "GPT": true, "HTTP": true, "IPV": true,
	"ISO": true, "MD": true, "PEP": true, "RFC": true, "RSA": true, "SHA": true, "SSL": true,
	"TLS": true, "UTF": true,
}

// Jira links the Jira tickets a pull request names to the Jira at URL. With
// no URL it links none. Projects, when set, are the only project keys taken.
type Jira struct {
	URL      string
	Projects map[string]bool
}

// JiraLink is a Jira ticket and its page.
type JiraLink struct {
	Key string `json:"key"`
	URL string `json:"url"`
}

// NewJira is the Jira at base, a URL like https://example.atlassian.net, that
// takes the comma-separated projects, any when there are none.
func NewJira(base, projects string) (Jira, error) {
	base = strings.TrimRight(strings.TrimSpace(base), "/")
	if base == "" {
		return Jira{}, nil
	}
	u, err := url.Parse(base)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return Jira{}, fmt.Errorf("the Jira URL %q is not an http or https URL", base)
	}
	j := Jira{URL: base}
	for p := range strings.SplitSeq(projects, ",") {
		if p = strings.ToUpper(strings.TrimSpace(p)); p != "" {
			if j.Projects == nil {
				j.Projects = map[string]bool{}
			}
			j.Projects[p] = true
		}
	}
	return j, nil
}

// Links links the tickets the texts name, the first texts' first, each once.
func (j Jira) Links(texts ...string) []JiraLink {
	if j.URL == "" {
		return nil
	}
	var links []JiraLink
	for _, key := range j.keys(texts...) {
		links = append(links, JiraLink{Key: key, URL: j.URL + "/browse/" + key})
	}
	return links
}

// keys are the Jira keys the texts name, in order, each once. A key stands
// apart: no letter or digit right before it, and none right after.
func (j Jira) keys(texts ...string) []string {
	var keys []string
	for _, text := range texts {
		for _, m := range jiraKeyRe.FindAllStringSubmatchIndex(text, -1) {
			start, end := m[0], m[1]
			project, key := text[m[2]:m[3]], text[start:end]
			switch {
			case endsAlnum(text[:start]), startsAlnum(text[end:]):
			case j.Projects != nil && !j.Projects[project], j.Projects == nil && notJira[project]:
			case !slices.Contains(keys, key):
				keys = append(keys, key)
			}
		}
	}
	return keys
}

// endsAlnum tells whether a letter or a digit ends s, startsAlnum whether
// one starts it.
func endsAlnum(s string) bool   { r, _ := utf8.DecodeLastRuneInString(s); return isAlnum(r) }
func startsAlnum(s string) bool { r, _ := utf8.DecodeRuneInString(s); return isAlnum(r) }

func isAlnum(c rune) bool { return unicode.IsLetter(c) || unicode.IsDigit(c) }
