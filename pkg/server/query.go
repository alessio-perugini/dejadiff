package server

import (
	"fmt"
	"slices"
	"strings"

	"github.com/alessio-perugini/dejadiff/pkg/github"
)

// A search of the text box of the pull request list, as on GitHub: words
// and "quoted phrases" a pull request must hold, in its number, title,
// author or branch, in either case. Words side by side must all hold, as
// with AND between them; OR keeps either side, NOT (or a - right before a
// word) leaves out what holds, and parentheses group. NOT binds tightest,
// then AND, then OR, and the operators count only in upper case, so "or"
// in a title is still a word. label:, author:, branch: and title: look at
// that field alone, is:draft and is:ready at the draft state, is:snoozed
// at a snooze not woken yet, is:waiting at the review threads waiting on
// the viewer's reply, is:stale at whether it has gone quiet, as
// prFilter.idle tells it, review: at the review decision and checks: at the
// checks of the head, as reviewDecisions and checkResults name them, and
// is:conflicting at whether it conflicts with its base; any other word with
// a colon is a word. A search that does not parse whole is read as far as
// it makes sense: a missing ) closes at the end, a stray ) or an
// operator with nothing to join is skipped.

// prText is a pull request as a search reads it, lower case.
type prText struct {
	sum                        github.PRSummary
	all, title, author, branch string
	labels                     []string
	snoozed, stale             bool
}

func newPRText(sum github.PRSummary) prText {
	t := prText{
		sum:    sum,
		title:  strings.ToLower(sum.Title),
		author: strings.ToLower(sum.Author),
		branch: strings.ToLower(sum.HeadRef),
	}
	t.all = fmt.Sprintf("#%d %s %s %s", sum.Number, t.title, t.author, t.branch)
	for _, l := range sum.Labels {
		t.labels = append(t.labels, strings.ToLower(l.Name))
	}
	return t
}

// prQuery tells whether a pull request holds a search; nil holds for any.
type prQuery func(prText) bool

// token is a word of a search: an operator or a parenthesis (op), else a
// term, key:value or a bare value. A quoted word is never an operator.
type token struct {
	op, key, value string
}

// tokenize splits a search into its words, parentheses apart, a leading -
// as NOT, quotes keeping spaces in.
func tokenize(s string) []token {
	var toks []token
	rs := []rune(s)
	for i := 0; i < len(rs); {
		switch c := rs[i]; {
		case c == ' ' || c == '\t' || c == '\n':
			i++
			continue
		case c == '(' || c == ')':
			toks = append(toks, token{op: string(c)})
			i++
			continue
		case c == '-' && i+1 < len(rs) && !strings.ContainsRune(" \t\n)", rs[i+1]):
			toks = append(toks, token{op: "NOT"})
			i++
			continue
		}
		var word strings.Builder
		quoted, colon := false, -1
		for i < len(rs) && !strings.ContainsRune(" \t\n()", rs[i]) {
			if rs[i] == '"' {
				quoted = true
				for i++; i < len(rs) && rs[i] != '"'; i++ {
					word.WriteRune(rs[i])
				}
				i++
				continue
			}
			if rs[i] == ':' && colon < 0 && !quoted {
				colon = word.Len()
			}
			word.WriteRune(rs[i])
			i++
		}
		w := word.String()
		switch {
		case !quoted && (w == "AND" || w == "OR" || w == "NOT"):
			toks = append(toks, token{op: w})
		case colon > 0 && colon < len(w)-1:
			toks = append(toks, token{key: strings.ToLower(w[:colon]), value: w[colon+1:]})
		case w != "":
			toks = append(toks, token{value: w})
		}
	}
	return toks
}

// parser reads a search into a query.
type parser struct {
	toks []token
}

func (p *parser) peek() string {
	if len(p.toks) == 0 {
		return ""
	}
	return p.toks[0].op
}

// both holds where a and b do, either one when the other is nil.
func both(a, b prQuery) prQuery {
	switch {
	case a == nil:
		return b
	case b == nil:
		return a
	}
	return func(x prText) bool { return a(x) && b(x) }
}

// either holds where a or b does; with a nil side, the other alone.
func either(a, b prQuery) prQuery {
	switch {
	case a == nil:
		return b
	case b == nil:
		return a
	}
	return func(x prText) bool { return a(x) || b(x) }
}

// parse reads the whole search, its stray parentheses skipped.
func (p *parser) parse() prQuery {
	var q prQuery
	for len(p.toks) > 0 {
		if p.peek() == ")" {
			p.toks = p.toks[1:]
			continue
		}
		q = both(q, p.or())
	}
	return q
}

func (p *parser) or() prQuery {
	q := p.and()
	for p.peek() == "OR" {
		p.toks = p.toks[1:]
		q = either(q, p.and())
	}
	return q
}

func (p *parser) and() prQuery {
	var q prQuery
	for {
		switch p.peek() {
		case "AND":
			p.toks = p.toks[1:]
			continue
		case "OR", ")":
			return q
		}
		if len(p.toks) == 0 {
			return q
		}
		q = both(q, p.not())
	}
}

func (p *parser) not() prQuery {
	switch p.peek() {
	case "NOT":
		p.toks = p.toks[1:]
		q := p.not()
		if q == nil {
			return nil
		}
		return func(x prText) bool { return !q(x) }
	case "(":
		p.toks = p.toks[1:]
		q := p.or()
		if p.peek() == ")" {
			p.toks = p.toks[1:]
		}
		return q
	case "AND", "OR", ")":
		// A NOT with nothing after it: the operator is left to and or or.
		return nil
	}
	if len(p.toks) == 0 {
		return nil
	}
	t := p.toks[0]
	p.toks = p.toks[1:]
	return prTerm(t)
}

// parsePRQuery reads a search of the pull request list.
func parsePRQuery(s string) prQuery {
	p := parser{toks: tokenize(s)}
	return p.parse()
}

// prTerm is the test of one term: nil for none, which holds for any.
func prTerm(t token) prQuery {
	v := strings.ToLower(t.value)
	switch t.key {
	case "label":
		return func(p prText) bool { return slices.Contains(p.labels, v) }
	case "author":
		return func(p prText) bool { return p.author == v }
	case "branch":
		return func(p prText) bool { return strings.Contains(p.branch, v) }
	case "title":
		return func(p prText) bool { return strings.Contains(p.title, v) }
	case "is":
		switch v {
		case "draft":
			return func(p prText) bool { return p.sum.Draft }
		case "ready":
			return func(p prText) bool { return !p.sum.Draft }
		case "conflicting":
			return func(p prText) bool { return p.sum.Mergeable == "CONFLICTING" }
		case "snoozed":
			return func(p prText) bool { return p.snoozed }
		case "waiting":
			return func(p prText) bool { return p.sum.Waiting > 0 }
		case "stale":
			return func(p prText) bool { return p.stale }
		}
	case "review":
		if _, ok := reviewDecisions[v]; ok {
			return func(p prText) bool { return decided(p.sum, v) }
		}
	case "checks":
		if r, ok := checkResults[v]; ok {
			return func(p prText) bool { return checksResult(p.sum) == r }
		}
	case "":
		return func(p prText) bool { return strings.Contains(p.all, v) }
	}
	all := t.key + ":" + v
	return func(p prText) bool { return strings.Contains(p.all, all) }
}

// reviewDecisions are GitHub's review decisions by the names its review:
// qualifier gives them; none is a repository that requires no review.
var reviewDecisions = map[string]string{
	"none": "", "required": "REVIEW_REQUIRED", "approved": "APPROVED", "changes_requested": "CHANGES_REQUESTED",
}

// decided tells whether the review decision of a pull request is the one
// name stands for in reviewDecisions, in any case; an unknown name holds for
// none.
func decided(sum github.PRSummary, name string) bool {
	d, ok := reviewDecisions[strings.ToLower(name)]
	return ok && sum.ReviewDecision == d
}

// checkResults are the results of checksResult by the names checks: gives
// them.
var checkResults = map[string]string{"failing": "fail", "pending": "wait", "passing": "pass", "none": ""}

// checksResult is the result of the checks of the head of a pull request,
// fail, wait or pass, as statusResult tells it; "" when it has none.
func checksResult(sum github.PRSummary) string {
	if sum.CI == "" {
		return ""
	}
	r, _ := github.StatusResult(sum.CI)
	return r
}
