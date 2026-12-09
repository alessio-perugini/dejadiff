// Package ansi turns the ANSI colours of a terminal diff engine into HTML.
package ansi

import (
	"cmp"
	"fmt"
	"html"
	"strconv"
	"strings"
)

// HTML turns terminal output into HTML for a <pre>: SGR colours and
// styles become spans, every other escape sequence is dropped, and the text
// is escaped. The 16 basic colours become classes (c0-c15 for text, k0-k15
// for background) so the page can match them to its theme; 256-colour and
// true colour codes become inline colours.
func HTML(s string) string {
	var b strings.Builder
	var st sgr
	open := "" // attributes of the span being written, "" for none
	for i := 0; i < len(s); {
		if s[i] != 0x1b {
			j := strings.IndexByte(s[i:], 0x1b)
			if j < 0 {
				j = len(s) - i
			}
			// Terminal tools reset styles often: text in the same style
			// shares one span.
			if attrs := st.attrs(); attrs != open {
				if open != "" {
					b.WriteString("</span>")
				}
				if attrs != "" {
					b.WriteString("<span" + attrs + ">")
				}
				open = attrs
			}
			b.WriteString(html.EscapeString(s[i : i+j]))
			i += j
			continue
		}
		if i+1 >= len(s) {
			break
		}
		switch s[i+1] {
		case '[': // CSI: parameters up to a final byte in @..~
			j := i + 2
			for j < len(s) && (s[j] < 0x40 || s[j] > 0x7e) {
				j++
			}
			if j < len(s) && s[j] == 'm' {
				st.apply(s[i+2 : j])
			}
			i = j + 1
		case ']': // OSC, like hyperlinks: up to BEL or ESC \
			j := i + 2
			for j < len(s) && s[j] != 0x07 && (s[j] != 0x1b || j+1 >= len(s) || s[j+1] != '\\') {
				j++
			}
			i = j + 1
			if j < len(s) && s[j] == 0x1b {
				i++
			}
		default:
			i += 2
		}
	}
	if open != "" {
		b.WriteString("</span>")
	}
	return b.String()
}

// sgr is the current text style. A colour is "" for the default, a palette
// index "0"-"15", or "#rrggbb".
type sgr struct {
	fg, bg                                string
	bold, dim, italic, underline, reverse bool
}

func (st *sgr) apply(params string) {
	p := strings.Split(strings.ReplaceAll(params, ":", ";"), ";")
	for i := 0; i < len(p); i++ {
		n, _ := strconv.Atoi(p[i])
		switch {
		case n == 0:
			*st = sgr{}
		case n == 1:
			st.bold = true
		case n == 2:
			st.dim = true
		case n == 3:
			st.italic = true
		case n == 4:
			st.underline = true
		case n == 7:
			st.reverse = true
		case n == 22:
			st.bold, st.dim = false, false
		case n == 23:
			st.italic = false
		case n == 24:
			st.underline = false
		case n == 27:
			st.reverse = false
		case n >= 30 && n <= 37:
			st.fg = strconv.Itoa(n - 30)
		case n >= 90 && n <= 97:
			st.fg = strconv.Itoa(n - 90 + 8)
		case n == 39:
			st.fg = ""
		case n >= 40 && n <= 47:
			st.bg = strconv.Itoa(n - 40)
		case n >= 100 && n <= 107:
			st.bg = strconv.Itoa(n - 100 + 8)
		case n == 49:
			st.bg = ""
		case n == 38 || n == 48:
			color, used := extendedColor(p[i+1:])
			i += used
			if n == 38 {
				st.fg = color
			} else {
				st.bg = color
			}
		}
	}
}

// extendedColor reads "5;n" (256 colours) or "2;r;g;b" (true colour) and
// says how many parameters it took.
func extendedColor(p []string) (string, int) {
	num := func(i int) int {
		if i >= len(p) {
			return 0
		}
		n, _ := strconv.Atoi(p[i])
		return min(max(n, 0), 255)
	}
	switch {
	case len(p) >= 2 && p[0] == "5":
		n := num(1)
		if n < 16 {
			return strconv.Itoa(n), 2
		}
		if n >= 232 {
			gray := 8 + 10*(n-232)
			return fmt.Sprintf("#%02x%02x%02x", gray, gray, gray), 2
		}
		levels := [6]int{0, 95, 135, 175, 215, 255}
		n -= 16
		return fmt.Sprintf("#%02x%02x%02x", levels[n/36], levels[n/6%6], levels[n%6]), 2
	case len(p) >= 4 && p[0] == "2":
		return fmt.Sprintf("#%02x%02x%02x", num(1), num(2), num(3)), 4
	}
	return "", len(p)
}

// attrs is the class and style attributes of a span in this style, or ""
// for plain text.
func (st sgr) attrs() string {
	var classes, styles []string
	for _, f := range []struct {
		on    bool
		class string
	}{{st.bold, "b"}, {st.dim, "d"}, {st.italic, "i"}, {st.underline, "u"}} {
		if f.on {
			classes = append(classes, f.class)
		}
	}
	fg, bg := st.fg, st.bg
	if st.reverse {
		fg, bg = cmp.Or(bg, "rv"), cmp.Or(fg, "rv")
	}
	for _, c := range []struct{ color, class, prop string }{{fg, "c", "color"}, {bg, "k", "background"}} {
		switch {
		case c.color == "":
		case c.color == "rv":
			classes = append(classes, "r"+c.class)
		case strings.HasPrefix(c.color, "#"):
			styles = append(styles, c.prop+":"+c.color)
		default:
			classes = append(classes, c.class+c.color)
		}
	}
	var attrs string
	if len(classes) > 0 {
		attrs += fmt.Sprintf(` class="%s"`, strings.Join(classes, " "))
	}
	if len(styles) > 0 {
		attrs += fmt.Sprintf(` style="%s"`, strings.Join(styles, ";"))
	}
	return attrs
}
