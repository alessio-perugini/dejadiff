package github

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

var prRefRe = regexp.MustCompile(`^(?:(?:https?://)?github\.com/)?([\w.-]+)/([\w.-]+)(?:/pulls?/|#)(\d+)(?:[/?#].*)?$`)

var nameRe = regexp.MustCompile(`^[\w.-]+$`)

// RepoRef identifies a repository.
type RepoRef struct {
	Owner string `json:"owner"`
	Repo  string `json:"repo"`
}

// PRRef identifies a pull request.
type PRRef struct {
	Owner  string `json:"owner"`
	Repo   string `json:"repo"`
	Number int    `json:"number"`
}

func (r PRRef) Key() string { return fmt.Sprintf("%s/%s#%d", r.Owner, r.Repo, r.Number) }

func (r PRRef) Valid() bool { return r.Number > 0 && ValidName(r.Owner) && ValidName(r.Repo) }

// ValidName also keeps owner and repo names usable as path segments of the mirror directory.
func ValidName(s string) bool { return nameRe.MatchString(s) && s != "." && s != ".." }

// Canonical spells an owner or repository name one way: GitHub ignores case
// in them, and Acme/Widgets must not become a second repository next to acme/widgets.
func Canonical(name string) string { return strings.ToLower(name) }

// ParsePRRef accepts a GitHub pull request URL or the owner/repo#123 shorthand.
func ParsePRRef(s string) (PRRef, error) {
	m := prRefRe.FindStringSubmatch(strings.TrimSpace(s))
	if m == nil {
		return PRRef{}, fmt.Errorf("%q is not a pull request (expected https://github.com/owner/repo/pull/123 or owner/repo#123)", s)
	}
	n, _ := strconv.Atoi(m[3])
	ref := PRRef{Owner: Canonical(m[1]), Repo: Canonical(m[2]), Number: n}
	if !ref.Valid() {
		return PRRef{}, fmt.Errorf("%q is not a valid pull request", s)
	}
	return ref, nil
}
