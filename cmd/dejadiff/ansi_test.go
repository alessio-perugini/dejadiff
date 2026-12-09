package main

import "testing"

func TestANSIHTML(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want string
	}{
		{name: "plain text is escaped", in: `if a < b && c > "d" {`, want: `if a &lt; b &amp;&amp; c &gt; &#34;d&#34; {`},
		{name: "bold red until reset", in: "\x1b[1;31mred\x1b[0m ok", want: `<span class="b c1">red</span> ok`},
		{name: "bright colour", in: "\x1b[92mnew", want: `<span class="c10">new</span>`},
		{name: "default colour keeps the style", in: "\x1b[31;1ma\x1b[39mb", want: `<span class="b c1">a</span><span class="b">b</span>`},
		{name: "256 colours", in: "\x1b[38;5;196mx\x1b[38;5;244my\x1b[38;5;3mz", want: `<span style="color:#ff0000">x</span><span style="color:#808080">y</span><span class="c3">z</span>`},
		{name: "true colour background", in: "\x1b[48;2;1;2;3mx\x1b[m", want: `<span style="background:#010203">x</span>`},
		{name: "colon separated true colour", in: "\x1b[38:2:255:128:0mx", want: `<span style="color:#ff8000">x</span>`},
		{name: "reverse swaps colours", in: "\x1b[7;32mx", want: `<span class="rc k2">x</span>`},
		{name: "hyperlinks are dropped", in: "\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x07", want: `link`},
		{name: "other sequences are dropped", in: "\x1b[Kline\x1b[2J", want: `line`},
		{name: "dangling escape", in: "x\x1b", want: `x`},
		{name: "same style across resets shares a span", in: "\x1b[32ma\x1b[0m\x1b[32mb\x1b[0mc", want: `<span class="c2">ab</span>c`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := ansiHTML(tt.in); got != tt.want {
				t.Errorf("got  %s\nwant %s", got, tt.want)
			}
		})
	}
}
