'use strict';

// syntax colours the code of the built-in diff view. A language is a list of
// rules, each a regex and the class of what it matches, joined in one regex:
// the leftmost match wins and, at the same place, the rule that comes first.
// lex runs a language over a line and gives back its tokens, as
// [start, end, class], with the state the next line starts in: inside a
// comment, a string or a fenced block that goes on, or null. A diff shows a
// file in pieces, so the state starts empty at each piece, and a comment
// opened above it is not known. The classes are roles every diff theme
// colours (style.css, .t-*): com(ment), kw (keyword), str(ing), con(stant),
// fn (a function, or the name a declaration gives), var(iable), tag,
// head(ing), b(old) and i(talic).
const syntax = (() => {
  // WORD is the class of a rule for names: a keyword or a constant of the
  // language's lists, a function when a call follows or a declaring keyword
  // comes before, plain otherwise.
  const WORD = 'word';
  const CALL = /\s*\(/y;
  const BLANK = /\s+/y;
  const NONBLANK = /\S/;

  // language joins the rules, after the lists of words by class and the
  // keywords that declare a name (func, class). A rule is [regex, class,
  // open], where class may be a function of the match, the line and where
  // the match starts, false for no match there. open makes the match go on
  // past the line: a sticky regex for the rest of it, which the next lines
  // are searched for from their start, or a function of the match and the
  // line that gives the state. soft are the words of the lists that are
  // keywords only before what their sticky regex matches, and names
  // elsewhere, as TypeScript's type in type T = … and in const type = ….
  function language({ rules, words = {}, defs = '', soft = {}, ci = false }) {
    const lookup = new Map();
    for (const [cls, list] of Object.entries(words)) {
      for (const w of list.split(/\s+/)) if (w) lookup.set(w, cls);
    }
    // A rule's match is its own group, after the groups of the rules before.
    const groups = [];
    let n = 1;
    for (const [re] of rules) {
      groups.push(n);
      n += new RegExp(`${re.source}|`).exec('').length;
    }
    const re = new RegExp(rules.map(([r]) => `(${r.source})`).join('|'), 'g');
    return { rules, groups, re, words: lookup, defs: new Set(defs.split(' ')), soft: new Map(Object.entries(soft)), ci };
  }

  function word(lang, line, start, end, def) {
    const text = line.slice(start, end);
    // A member, as in x.type, is no keyword.
    const member = line[start - 1] === '.' && line[start - 2] !== '.';
    const w = lang.ci ? text.toLowerCase() : text;
    const cls = !member && lang.words.get(w);
    const before = lang.soft.get(w);
    if (before) before.lastIndex = end;
    if (cls && (!before || before.test(line))) return cls;
    BLANK.lastIndex = def;
    if (def >= 0 && BLANK.test(line) && BLANK.lastIndex === start) return 'fn';
    CALL.lastIndex = end;
    return CALL.test(line) ? 'fn' : null;
  }

  function lex(lang, line, state) {
    const tokens = [];
    let pos = 0;
    if (state) {
      [pos, state] = carry(line, state, tokens);
      if (state) return [tokens, state];
    }
    let next = null; // a state that starts on the next line, as a heredoc's
    let def = -1; // where the last name ended, when it declares the next one
    const { re } = lang;
    re.lastIndex = pos;
    for (let m = re.exec(line); m; m = re.exec(line)) {
      const start = m.index;
      let end = re.lastIndex;
      let k = 0;
      while (m[lang.groups[k]] === undefined) k++;
      const [, rule, open] = lang.rules[k];
      let cls = rule;
      if (rule === WORD) {
        cls = word(lang, line, start, end, def);
        def = cls === 'kw' && lang.defs.has(lang.ci ? m[0].toLowerCase() : m[0]) ? end : -1;
      } else if (typeof rule === 'function') {
        cls = rule(m[0], line, start);
      }
      if (cls === false || end === start) {
        re.lastIndex = start + 1;
        continue;
      }
      const opened = typeof open === 'function' ? open(m[0], line) : open && { end: open, cls };
      if (opened?.later) {
        next = opened;
      } else if (opened) {
        opened.end.lastIndex = end;
        if (opened.end.exec(line)) end = opened.end.lastIndex;
        else [end, state] = [line.length, opened];
      }
      if (cls && end > start) tokens.push([start, end, cls]);
      if (state) return [tokens, state];
      re.lastIndex = end;
    }
    return [tokens, next];
  }

  // carry goes on with what the line before left open. It gives back where
  // the rest of the line starts, and the state when the line does not close it.
  function carry(line, state, tokens) {
    if (state.end) {
      state.end.lastIndex = 0;
      const closed = state.end.exec(line);
      const stop = closed ? state.end.lastIndex : line.length;
      if (stop > 0) tokens.push([0, stop, state.cls]);
      return [stop, closed ? null : state];
    }
    if (state.indent !== undefined) {
      // A block of text, as YAML's after | or >: the lines indented deeper, and blank ones.
      const indent = line.search(NONBLANK);
      if (indent >= 0 && indent <= state.indent) return [0, null];
      if (indent >= 0) tokens.push([indent, line.length, state.cls]);
      return [line.length, state];
    }
    // Another language inside, as in a fenced block of Markdown, up to the line that closes it.
    if (state.close.test(line)) {
      tokens.push([0, line.length, state.cls]);
      return [line.length, null];
    }
    if (!state.inner) return [line.length, state];
    const [inner, after] = lex(state.inner, line, state.state);
    tokens.push(...inner);
    return [line.length, { ...state, state: after }];
  }

  const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const escape = (s) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]);

  // paint escapes s with a .t-* span for each token, [start, end, class], and
  // an .x span around each run of changed characters of marks, [start, end],
  // which may hold several tokens. Both are in order and do not overlap.
  function paint(s, tokens, marks) {
    if (!tokens.length && !marks.length) return escape(s);
    let html = '';
    let t = 0;
    let m = 0;
    let marked = false;
    for (let pos = 0; pos < s.length;) {
      while (t < tokens.length && tokens[t][1] <= pos) t++;
      while (m < marks.length && marks[m][1] <= pos) m++;
      const tok = tokens[t];
      const mark = marks[m];
      const inTok = tok !== undefined && tok[0] <= pos;
      const inMark = mark !== undefined && mark[0] <= pos;
      let end = s.length;
      if (tok) end = Math.min(end, inTok ? tok[1] : tok[0]);
      if (mark) end = Math.min(end, inMark ? mark[1] : mark[0]);
      if (inMark !== marked) {
        html += inMark ? '<span class="x">' : '</span>';
        marked = inMark;
      }
      const text = escape(s.slice(pos, end));
      html += inTok ? `<span class="t-${tok[2]}">${text}</span>` : text;
      pos = end;
    }
    return marked ? `${html}</span>` : html;
  }

  // ---------- rules more languages share ----------

  const LINE_COMMENT = [/\/\/.*/, 'com'];
  const BLOCK_COMMENT = [/\/\*/, 'com', /.*?\*\//y];
  const HASH_COMMENT = [/#.*/, 'com'];
  const DQ = [/"(?:[^"\\]|\\.)*"/, 'str'];
  const SQ = [/'(?:[^'\\]|\\.)*'/, 'str'];
  // Strings that may go on over lines.
  const DQ_LINES = [/"/, 'str', /(?:[^"\\]|\\.)*"/y];
  const SQ_LINES = [/'/, 'str', /(?:[^'\\]|\\.)*'/y];
  const TRIPLE_DQ = [/"""/, 'str', /(?:[^"\\]|\\.|"(?!""))*"""/y];
  const TRIPLE_SQ = [/'''/, 'str', /(?:[^'\\]|\\.|'(?!''))*'''/y];
  const NUMBER = [/\b(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)(?:[a-zA-Z]\w*)?\b|(?<![\w.])\.\d[\d_]*(?:[eE][+-]?\d+)?\b/, 'con'];
  const IDENT = [/[A-Za-z_]\w*/, WORD];
  const ANNOTATION = [/@[A-Za-z_][\w.]*/, 'fn'];
  const SHELL_VAR = [/\$(?:\{[^}]*\}|[A-Za-z_]\w*|[@*#?$!0-9-])/, 'var'];

  // heredoc is the text after <<ID, up to the line that is ID.
  const HEREDOC_ID = /<<[-~]?\s*['"\\]?([A-Za-z_]\w*)/;
  const heredoc = (text) => ({ end: new RegExp(`\\s*${HEREDOC_ID.exec(text)[1]}\\s*$`, 'y'), cls: 'str', later: true });
  // rawString is a raw string whose end is its quote and the marks it opened
  // with, as Rust's r#"…"# and Swift's #"…"#.
  const rawString = (text) => ({ end: new RegExp(`.*?"${'#'.repeat(text.split('#').length - 1)}`, 'y'), cls: 'str' });

  const cLike = ({ kw, con = 'true false null', defs = 'class', soft, strings = [DQ, SQ], extra = [] }) => language({
    rules: [LINE_COMMENT, BLOCK_COMMENT, ...strings, ...extra, NUMBER, IDENT],
    words: { kw, con },
    defs,
    soft,
  });

  // Strings whose interpolations may hold strings of their own, as
  // "${m["k"]}" in Kotlin, "\(d["k"])" in Swift and "#{h["k"]}" in Ruby.
  const DOLLAR_DQ = [/"(?:[^"\\$]|\\.|\$\{(?:[^{}"]|"(?:[^"\\]|\\.)*"|\{[^{}]*\})*\}|\$)*"/, 'str'];
  const DOLLAR_SQ = [/'(?:[^'\\$]|\\.|\$\{(?:[^{}']|'(?:[^'\\]|\\.)*'|\{[^{}]*\})*\}|\$)*'/, 'str'];
  const SWIFT_DQ = [/"(?:[^"\\]|\\\((?:[^()"]|"(?:[^"\\]|\\.)*"|\([^()]*\))*\)|\\.)*"/, 'str'];
  const HASH_DQ = [/"(?:[^"\\#]|\\.|#\{(?:[^{}"]|"(?:[^"\\]|\\.)*"|\{[^{}]*\})*\}|#)*"/, 'str'];

  // ---------- languages ----------

  const GO = language({
    rules: [LINE_COMMENT, BLOCK_COMMENT, DQ, SQ, [/`/, 'str', /[^`]*`/y], NUMBER, IDENT],
    words: {
      kw: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range '
        + 'return select struct switch type var bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune '
        + 'string uint uint8 uint16 uint32 uint64 uintptr any comparable',
      con: 'true false nil iota',
    },
    defs: 'func type',
  });

  // A slash starts a regex where a value may start, not after one, nor after
  // a } or a <, which in JSX close an attribute or open a closing tag.
  const REGEX_AFTER = /(?:^|[(,=:[!&|?{;*%>~^]|(?<![+-])[+-]|\b(?:return|typeof|case|in|of|delete|void|throw|yield|await))\s*$/;
  // A tag of JSX starts where a value may, or closes one.
  const JSX_AFTER = /(?:^|[(,=:?&|{}[;>]|\breturn)\s*$/;
  const JS_KW = 'as async await break case catch class const continue debugger default delete do else enum export extends '
    + 'finally for from function if implements import in instanceof interface let new of private protected public readonly '
    + 'return static super switch this throw try typeof var void while with yield';
  const script = ({ ts = false, jsx = false }) => language({
    rules: [
      [/^#!.*/, 'com'],
      // The text of a JSX element, up to the tag that closes it on its line, is no code.
      ...(jsx ? [[/(?<=>)(?:[^<>{}'"`]|(?<=\w)'(?=\w))+(?=<\/)/, null]] : []),
      LINE_COMMENT, BLOCK_COMMENT, DQ, SQ,
      // A template, past the ${…} in it, which may hold strings and templates of their own.
      [/`/, 'str', /(?:[^`\\$]|\\.|\$(?!\{)|\$\{(?:[^{}`]|`(?:[^`\\]|\\.)*`|\{[^{}]*\})*\})*`/y],
      // A tag, not the type parameters of an arrow function: <T,>, <T extends U>.
      ...(jsx ? [[/<\/?[A-Za-z][\w.:-]*(?![\w.:-]|\s*,|\s+extends\b)/, (text, line, start) => (text[1] === '/' || JSX_AFTER.test(line.slice(0, start))) && 'tag']] : []),
      [/\/(?![*/])(?:[^/\\[]|\\.|\[(?:[^\]\\]|\\.)*\])+\/[dgimsuyv]*/, (text, line, start) => REGEX_AFTER.test(line.slice(0, start)) && 'tag'],
      [/@[A-Za-z_$][\w$.]*/, 'fn'],
      NUMBER,
      // A name before : or = is a key, a property or an attribute, even when it is a keyword.
      [/(?!default\b)[A-Za-z_$][\w$]*(?=\??:(?!:)|=(?![=>]))/, null],
      [/[A-Za-z_$][\w$]*/, WORD],
    ],
    words: {
      kw: ts ? `${JS_KW} abstract declare keyof infer namespace override satisfies type` : JS_KW,
      con: `true false null undefined NaN Infinity${ts ? ' any bigint boolean never number object string symbol unknown' : ''}`,
    },
    defs: 'function class interface type enum extends implements namespace',
    // from names a module, and type declares one or imports some; elsewhere they are names.
    soft: { from: /\s*['"`]/y, type: /\s+[A-Za-z_${*]/y },
  });
  const JS = script({ jsx: true });
  const TS = script({ ts: true });
  const TSX = script({ ts: true, jsx: true });

  const PREFIX = '[rRbBuUfF]{0,2}';
  const PYTHON = language({
    rules: [
      HASH_COMMENT,
      [new RegExp(`${PREFIX}"""`), 'str', TRIPLE_DQ[2]],
      [new RegExp(`${PREFIX}'''`), 'str', TRIPLE_SQ[2]],
      [new RegExp(`${PREFIX}${DQ[0].source}`), 'str'],
      [new RegExp(`${PREFIX}${SQ[0].source}`), 'str'],
      [/(?=@)(?<=^\s*)@[\w.]+/, 'fn'],
      NUMBER,
      IDENT,
    ],
    words: {
      kw: 'and as assert async await break class continue def del elif else except finally for from global if import in is '
        + 'lambda nonlocal not or pass raise return try while with yield',
      con: 'True False None',
    },
    defs: 'def class',
  });

  const SHELL = language({
    rules: [
      [/(?<!\S)#.*/, 'com'],
      // An escaped character, as the quote of 'it'\''s', opens nothing.
      [/\\[\s\S]/, null],
      // A heredoc, not a shift in $(( )).
      [/(?=<<)(?<!<|\(\([^)]*)<<-?\s*(?:'[A-Za-z_]\w*'|"[A-Za-z_]\w*"|\\?[A-Za-z_]\w*)/, 'kw', heredoc],
      [/\$'(?:[^'\\]|\\.)*'/, 'str'],
      // A double-quoted string, past a $( ) in it that holds quotes of its own.
      [/"/, 'str', /(?:[^"\\$]|\\.|\$(?!\()|\$\((?:[^()"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*'|\([^()]*\))*\))*"/y],
      [/'/, 'str', /[^']*'/y],
      SHELL_VAR,
      [/(?=[A-Za-z_])(?<=^\s*(?:(?:export|local|readonly|declare)\s+)?)[A-Za-z_]\w*(?==)/, 'var'],
      // A word, not a piece of a flag or a path: -in, /usr/local.
      [/(?<![\w./-])[A-Za-z_][\w-]*/, WORD],
    ],
    words: {
      kw: 'if then else elif fi case esac for while until do done in function select time return exit break continue local '
        + 'export readonly declare typeset unset source alias shift trap eval exec set',
      con: 'true false',
    },
    defs: 'function',
  });

  // A plain YAML value is a constant when it reads as one.
  const YAML_CONSTANT = /^(?:true|false|yes|no|on|off|null|~|[-+]?(?:\.inf|\.nan|0x[\da-f]+|0o[0-7]+|\d[\d_]*(?:\.\d*)?(?:e[-+]?\d+)?))$/i;
  // The text of a block goes on while it is indented deeper than its key,
  // or than its dash in a list.
  const BLOCK_START = /-\s+[|>]|[^\s-]/;
  // The rules starting with a lookbehind check their first character first,
  // so a long run of blanks is not searched again at each of its places.
  const YAML = language({
    rules: [
      [/(?<!\S)#.*/, 'com'],
      [/^(?:---|\.\.\.)(?=\s|$)/, 'kw'],
      [/(?=\S)(?<=^\s*(?:-\s+)*)(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|(?!-\s)[^\s#'"{}[\],&*!|>%@`](?:[^#]|(?<=\S)#)*?(?<=\S))(?=\s*:(?:\s|$))/, 'tag'],
      [/(?<=^|[\s[{,])[&*][^\s,[\]{}]+/, 'var'],
      [/(?<=^|\s)!!?[\w/:.-]*/, 'kw'],
      [/(?=[|>])(?<=(?::|^\s*(?:-\s+)*-)\s+)[|>][-+\d]*(?=\s*(?:#.*)?$)/, 'kw', (text, line) => ({ indent: line.search(BLOCK_START), cls: 'str', later: true })],
      // Quotes open a string only where a value starts, not in a word as server's.
      [/(?<![^\s[{,:])"/, 'str', DQ_LINES[2]],
      [/(?<![^\s[{,:])'/, 'str', /(?:[^']|'')*'(?!')/y],
      // In a {…} or […] of the line, its keys, and its values up to a , ] or }.
      [/(?=[^\s,[\]{}:#'"])(?<=[{[,]\s*)(?<=[{[]\s*|[{[][^\]}]*,\s*)[^\s,[\]{}:#'"][^,[\]{}:#]*?(?<=\S)(?=\s*:(?:\s|$))/, 'tag'],
      [/(?=[^\s,[\]{}#])(?<=[{[,]\s*|:\s+)(?<=[{[]\s*|[{[][^\]}]*(?:,\s*|:\s+))[^\s,[\]{}#'"&*!|>%@`](?:[^,[\]{}#:]|:(?!\s))*?(?<=\S)(?=\s*[,\]}])/, (text) => (YAML_CONSTANT.test(text) ? 'con' : 'str')],
      // A value after its key, or after the dash of an item, outside a {…} or […].
      [/(?=\S)(?<=(?::|^\s*(?:-\s+)*-)\s+)(?<![{[][^\]}]*)[^\s#'"&*!|>{}[\],%@`](?:[^#]|(?<=\S)#)*?(?<=\S)(?=\s+#|\s*$)/, (text) => (YAML_CONSTANT.test(text) ? 'con' : 'str')],
      // An indented line that is no key nor item: a value on the line after
      // its key, or one that goes on from the line before.
      [/(?=[^\s#'"&*!|>{}[\],%@`-])(?<=^\s+)[^\s#'"&*!|>{}[\],%@`-](?:[^#]|(?<=\S)#)*?(?<=\S)(?=\s+#|\s*$)/, 'str'],
    ],
  });

  const JSON_LANG = language({
    rules: [LINE_COMMENT, BLOCK_COMMENT, [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'con'], DQ, NUMBER, [/\b(?:true|false|null)\b/, 'con']],
  });

  const SQL = language({
    rules: [
      [/--.*/, 'com'],
      BLOCK_COMMENT,
      // E'…' takes backslash escapes, '…' only ''.
      [/[eE]'/, 'str', /(?:[^'\\]|\\.|'')*'/y],
      [/'/, 'str', /(?:[^']|'')*'/y],
      // Quoted names, as "order" and `order`, are names.
      [/"(?:[^"]|"")*"|`[^`]*`/, null],
      // $$…$$ on one line is text, unless it is the body of a function or a DO.
      [/(?=\$\$)(?<!\b(?:[aA][sS]|[dD][oO])\s*)\$\$(?:[^$]|\$(?!\$))*\$\$/, 'str'],
      [/\$\w*\$/, 'con'],
      [/\$\d+|(?<![:\w]):[A-Za-z_]\w*|@@?[A-Za-z_]\w*/, 'var'],
      NUMBER,
      [/[A-Za-z_][\w$]*/, WORD],
    ],
    words: {
      kw: 'add after all alter analyze and any array as asc authorization before begin between bigint bigserial binary bit '
        + 'bool boolean both by bytea cascade case cast char character check collate column comment commit concurrently '
        + 'conflict constraint create cross current cursor database date datetime day dec decimal declare default deferrable '
        + 'delete desc distinct do domain double drop each else enable disable end enum escape except exclude execute exists '
        + 'explain extension false fetch filter first float for foreign from full function grant group having if ilike in '
        + 'index inherits initially inner insert int integer intersect interval into is isolation join json jsonb key '
        + 'language last lateral leading left level like limit local materialized minute month natural next no not nothing '
        + 'nulls numeric of offset on only or order outer over owner partition placing policy precision primary procedure '
        + 'public range read real recursive references refresh rename replace restrict returning returns revoke right role '
        + 'rollback row rows savepoint schema second security select sequence serial session set similar smallint some '
        + 'table tablespace temp temporary text then time timestamp timestamptz to trailing transaction trigger truncate '
        + 'type union unique unlogged update usage user using uuid vacuum values varchar varying view when where window '
        + 'with within without work year zone',
      con: 'true false null unknown',
    },
    ci: true,
  });

  // A fenced block of Markdown is in the language its fence names, if known,
  // up to a fence of the same mark at least as long.
  const FENCE = /^\s*([`~]{3,})\s*([^\s`{]*)/;
  const MARKDOWN = language({
    rules: [
      [/^\s*(?:`{3,}(?!.*`)|~{3,}).*/, 'com', (text) => {
        const [, mark, info] = FENCE.exec(text);
        return { close: new RegExp(`^\\s*${mark[0]}{${mark.length},}\\s*$`), inner: named(info), state: null, cls: 'com', later: true };
      }],
      [/^\s{0,3}#{1,6}(?=\s|$).*/, 'head'],
      [/^\s{0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|=+)$/, 'com'],
      [/^\s{0,3}>[>\s]*/, 'tag'],
      [/^\s*(?:[-*+]|\d{1,9}[.)])(?=\s)/, 'var'],
      [/<!--/, 'com', /.*?-->/y],
      [/``.+?``|`[^`]+`/, 'str'],
      [/(?<![\w\\])\*\*(?=\S).*?\S\*\*|(?<![\w\\])__(?=\S).*?\S__(?!\w)/, 'b'],
      [/(?<![\w*\\])\*(?=[^\s*]).*?(?<=[^\s\\])\*(?![\w*])|(?<![\w\\])_(?=[^\s_]).*?(?<=[^\s\\])_(?!\w)/, 'i'],
      [/(?<=\])\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"]*")?\)/, 'str'],
      [/<https?:\/\/[^>\s]*>/, 'str'],
      [/<\/?[A-Za-z][\w-]*/, 'tag'],
    ],
  });

  const MARKUP = language({
    rules: [
      [/<!--/, 'com', /.*?-->/y],
      [/<!\[CDATA\[/, 'str', /.*?\]\]>/y],
      // A script or a style, from the line after its tag up to the line that closes it.
      [/<(?:script|style)(?=[\s>])(?![^>]*\bsrc=)[^>]*>(?=\s*$)/, 'tag', (text) => (text[2] === 'c'
        ? { close: /<\/script>/, inner: JS, state: null, cls: 'tag', later: true }
        : { close: /<\/style>/, inner: CSS, state: null, cls: 'tag', later: true })],
      [/<![A-Za-z][^>]*>?|<\?[\w-]+|\?>/, 'kw'],
      [/<\/?[A-Za-z][\w:.-]*/, 'tag'],
      [/(?<=\s)[A-Za-z_:][\w:.-]*(?=\s*=\s*["'])/, 'con'],
      [/(?=["'])(?<==\s*)(?:"[^"]*"|'[^']*')/, 'str'],
      [/&(?:#\d+|#[xX][\da-fA-F]+|\w+);/, 'con'],
    ],
  });

  const style = ({ lineComments }) => language({
    rules: [
      BLOCK_COMMENT,
      ...(lineComments ? [LINE_COMMENT] : []),
      [/url\([^)]*\)/, 'str'],
      DQ,
      SQ,
      [/@[\w-]+/, 'kw'],
      [/--[\w-]+|\$[\w-]+/, 'var'],
      [/(?<=[:\s,(])#[\da-fA-F]{3,8}(?![\w-])/, 'con'],
      [/![a-z]+/, 'kw'],
      [/(?=[-A-Za-z])(?<=(?:^|[{;])\s*)-?[A-Za-z][\w-]*(?=\s*:(?!:)(?![^;{]*\{))/, 'con'],
      [/(?<![\w-])-?(?:\d+(?:\.\d+)?|\.\d+)(?:%|[A-Za-z]+)?/, 'con'],
      [/(?<![\w-])[.#][A-Za-z_-][\w-]*/, 'fn'],
      [/::?[A-Za-z][\w-]*/, 'kw'],
      [/[A-Za-z_-][\w-]*/, WORD],
    ],
  });
  const CSS = style({ lineComments: false });
  const SCSS = style({ lineComments: true });

  const HCL = language({
    rules: [
      HASH_COMMENT, LINE_COMMENT, BLOCK_COMMENT,
      [/<<-?[A-Za-z_]\w*/, 'str', heredoc],
      // A string, past a ${…} or %{…} in it that holds strings of its own.
      [/"(?:[^"\\$%]|\\.|[$%](?!\{)|[$%]\{(?:[^{}"]|"(?:[^"\\]|\\.)*")*\})*"/, 'str'],
      [/(?=[\w-])(?<=^\s*)[\w-]+(?=\s*=(?!=))/, 'con'],
      // A block's type, before its labels and brace.
      [/(?=[\w-])(?<=^\s*)[\w-]+(?=(?:\s+"[^"]*")*\s*\{)/, 'kw'],
      NUMBER,
      IDENT,
    ],
    words: {
      kw: 'for in if else endif endfor',
      con: 'true false null',
    },
  });

  const DOCKERFILE = language({
    rules: [
      [/^\s*#.*/, 'com'],
      [/(?=[A-Z])(?<=^\s*)(?:FROM|RUN|CMD|LABEL|MAINTAINER|EXPOSE|ENV|ADD|COPY|ENTRYPOINT|VOLUME|USER|WORKDIR|ARG|ONBUILD|STOPSIGNAL|HEALTHCHECK|SHELL)(?=\s|$)/, 'kw'],
      [/(?=AS|as)(?<=^\s*FROM\s.*\s)(?:AS|as)(?=\s)/, 'kw'],
      [/(?<=\s)--[\w-]+/, 'con'],
      SHELL_VAR,
      DQ,
      SQ,
    ],
  });

  const MAKEFILE = language({
    rules: [
      // In a recipe, a # starts a comment only where the shell takes it for one.
      [/(?=#)(?<!\\)(?<!^\t.*[^\s@;-])#.*/, 'com'],
      [/(?=[-a-z])(?<=^\s*)(?:-?include|sinclude|ifeq|ifneq|ifdef|ifndef|else|endif|define|endef|export|unexport|override|undefine|vpath)(?=\s|$)/, 'kw'],
      [/\$(?:\([^)]*\)|\{[^}]*\}|[@<^+?*%|$])/, 'var'],
      [/^[^\s:=#][^:=#]*?(?<=\S)(?=\s*::?(?!=))/, 'fn'],
      [/(?=[\w.-])(?<=^\s*(?:(?:export|override)\s+)?)[\w.-]+(?=\s*(?::{1,3}|[+?!])?=)/, 'var'],
      DQ,
      SQ,
    ],
  });

  const TOML = language({
    rules: [
      HASH_COMMENT,
      // A table's header is alone on its line, unlike an array in an array.
      [/^\s*\[\[?[^\][,]*\]\]?(?=\s*(?:#.*)?$)/, 'tag'],
      TRIPLE_DQ,
      [/'''/, 'str', /(?:[^']|'(?!''))*'''/y],
      DQ,
      [/'[^']*'/, 'str'],
      [/(?=[\w.\-"'])(?<=(?:^|[{,])\s*)[\w.\-"']+(?=\s*=)/, 'con'],
      [/\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?/, 'con'],
      NUMBER,
      [/\b(?:true|false|inf|nan)\b/, 'con'],
    ],
  });

  const INI = language({
    rules: [
      [/^\s*[#;!].*/, 'com'],
      [/^\s*\[[^\]]*\]/, 'tag'],
      [/(?=e)(?<=^\s*)export(?=\s)/, 'kw'],
      [/(?=\S)(?<=^\s*(?:export\s+)?)[^\s=:#;[][^=:]*?(?<=\S)(?=\s*[=:])/, 'con'],
      DQ,
      SQ,
      SHELL_VAR,
    ],
  });

  const PROTO = cLike({
    kw: 'syntax edition package import option message enum service rpc returns stream oneof map repeated optional required '
      + 'reserved extend extensions to max weak public group double float int32 int64 uint32 uint64 sint32 sint64 fixed32 '
      + 'fixed64 sfixed32 sfixed64 bool string bytes',
    con: 'true false',
    defs: 'message enum service rpc',
    // A field's name, as to in Timestamp to = 2, even when it is a keyword.
    extra: [[/(?=[A-Za-z_])(?<=^\s*(?:(?:optional|required|repeated)\s+)?(?:map<[^>]*>|[\w.]+)\s+)[A-Za-z_]\w*(?=\s*=\s*\d)/, null]],
  });

  const HURL = language({
    rules: [
      [/^(?:GET|HEAD|POST|PUT|DELETE|CONNECT|OPTIONS|TRACE|PATCH|LINK|UNLINK|PURGE|LOCK|UNLOCK|PROPFIND|VIEW|QUERY)(?=\s)/, 'kw'],
      [/(?=\S)(?<=^(?!HTTP)[A-Z]+\s+)(?:\{\{.*?\}\}|\S)+/, 'str'],
      [/^HTTP(?:\/[\d.*]+)?(?=\s)/, 'kw'],
      [/(?<!\S)#.*/, 'com'],
      [/^\s*\[[A-Za-z]+\]/, 'tag'],
      [/\{\{[^{}]*\}\}/, 'var'],
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'con'],
      [/^\s*[\w.-]+(?=\s*:)/, 'con'],
      [/(?=\/)(?<=\b(?:matches|regex|replaceRegex)\s+)\/(?:[^/\\]|\\.)*\//, 'tag'],
      DQ,
      // A body over lines, after a request or as the value of an assert.
      [/(?<=^|\s)```\w*\s*$/, 'str', () => ({ end: /\s*```\s*$/y, cls: 'str', later: true })],
      [/`(?:[^`\\]|\\.)*`/, 'str'],
      [/(?<![\w.-])\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?(?![\w.-])/, 'con'],
      NUMBER,
      IDENT,
    ],
    words: {
      kw: 'status url header cookie body bytes xpath jsonpath regex sha256 md5 variable duration certificate ip version redirects '
        + 'not startsWith endsWith contains matches exists includes isBoolean isCollection isDate isEmpty isFloat isInteger '
        + 'isIsoDate isNumber isString isIpv4 isIpv6 count nth decode format replace split toDate toFloat toInt urlDecode '
        + 'urlEncode htmlEscape htmlUnescape daysAfterNow daysBeforeNow',
      con: 'true false null',
    },
  });

  const GO_MOD = language({
    rules: [
      LINE_COMMENT,
      [/(?=[a-z])(?<=^\s*)(?:module|go|toolchain|godebug|require|replace|exclude|retract|tool|ignore|use)(?=\s|$)/, 'kw'],
      [/(?<=[\s[,])(?:go)?v?\d+(?:\.\d+)*(?:[-+][\w.+-]*)?(?=[\s,\]]|$)/, 'con'],
      DQ,
    ],
  });

  const DIFF = language({
    rules: [
      // A file's header has a path, unlike a removed line as --- x.
      [/^(?:\+\+\+|---)(?:\s+(?:[ab]\/|\/dev\/null|"[ab]\/|\S+\t).*)?$/, 'head'],
      [/^\+.*/, 'tag'],
      [/^-.*/, 'kw'],
      [/^@@.*?@@/, 'con'],
      [/^(?:diff|index|similarity|rename|new file|deleted file|old mode|new mode)\b.*/, 'com'],
    ],
  });

  const JAVA = cLike({
    kw: 'abstract assert break case catch class const continue default do else enum extends final finally for goto if '
      + 'implements import instanceof interface native new package permits private protected public record return sealed '
      + 'static strictfp super switch synchronized this throw throws transient try var volatile while yield boolean byte '
      + 'char double float int long short void',
    defs: 'class interface enum record extends implements',
    soft: { record: /\s+[A-Z]\w*\s*[(<]/y },
    strings: [TRIPLE_DQ, DQ, SQ],
    extra: [ANNOTATION],
  });

  const KOTLIN = cLike({
    kw: 'abstract actual annotation as break by catch class companion const constructor continue crossinline data do else '
      + 'enum expect external final finally for fun if import in infix init inline inner interface internal is lateinit '
      + 'noinline object open operator out override package private protected public reified return sealed super suspend '
      + 'tailrec this throw try typealias typeof val var vararg when where while',
    defs: 'fun class interface object typealias',
    soft: { data: /\s+class\b/y },
    strings: [[/"""/, 'str', /.*?"""/y], DOLLAR_DQ, SQ],
    // A name in backticks, as a test's, is one name: no keywords in it.
    extra: [ANNOTATION, [/`[^`]+`/, WORD]],
  });

  const SCALA = cLike({
    kw: 'abstract case catch class def do else end enum export extends final finally for forSome given if implicit import '
      + 'lazy match new object override package private protected return sealed super then this throw trait try type using '
      + 'val var while with yield',
    defs: 'def class object trait type enum extends',
    strings: [[/"""/, 'str', /.*?"""/y], DOLLAR_DQ, SQ],
    extra: [ANNOTATION],
  });

  const GROOVY = cLike({
    kw: 'as assert break case catch class const continue def default do else enum extends final finally for goto if '
      + 'implements import in instanceof interface new package private protected public return static super switch this '
      + 'throw throws trait try var while boolean byte char double float int long short void',
    defs: 'def class interface trait enum',
    strings: [TRIPLE_DQ, TRIPLE_SQ, DOLLAR_DQ, SQ],
    extra: [ANNOTATION],
  });

  const C_KW = 'auto break case char const continue default do double else enum extern float for goto if inline int long '
    + 'register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while '
    + '_Alignas _Alignof _Atomic _Bool _Complex _Generic _Noreturn _Static_assert _Thread_local bool';
  const PREPROCESSOR = [[/(?=#)(?<=^\s*)#\s*[a-z]+/, 'kw'], [/(?=<)(?<=^\s*#\s*include\s*)<[^>]*>/, 'str']];
  const C = cLike({ kw: C_KW, con: 'true false NULL', defs: 'struct enum union', extra: PREPROCESSOR });
  // A raw string, R"tag(…)tag", ends at its parenthesis and tag.
  const RAW_TAG = /"(\w*)\(/;
  const CPP = cLike({
    kw: `${C_KW} alignas alignof and asm bitand bitor catch char8_t char16_t char32_t class co_await co_return co_yield `
      + 'compl concept consteval constexpr constinit const_cast decltype delete dynamic_cast explicit export final friend '
      + 'mutable namespace new noexcept not operator or override private protected public reinterpret_cast requires '
      + 'static_assert static_cast template this thread_local throw try typeid typename using virtual wchar_t xor',
    con: 'true false nullptr NULL',
    defs: 'class struct enum union namespace concept',
    strings: [[/(?:u8|[uUL])?R"\w{0,16}\(/, 'str', (text) => ({ end: new RegExp(`.*?\\)${RAW_TAG.exec(text)[1]}"`, 'y'), cls: 'str' })], DQ, SQ],
    // A number with digit separators, as 100'000.
    extra: [...PREPROCESSOR, [/\b\d+(?:'\d+)+\b/, 'con']],
  });

  const CSHARP = cLike({
    kw: 'abstract as async await base bool break byte case catch char checked class const continue decimal default '
      + 'delegate do double dynamic else enum event explicit extern finally fixed float for foreach global goto if '
      + 'implicit in init int interface internal is lock long nameof namespace new object operator out override params '
      + 'private protected public readonly record ref required return sbyte scoped sealed short sizeof stackalloc static '
      + 'string struct switch this throw try typeof uint ulong unchecked unsafe ushort using var virtual void volatile when '
      + 'where while with yield',
    defs: 'class interface struct enum record namespace delegate',
    soft: { record: /\s+(?:struct\s+|class\s+)?[A-Z]\w*/y },
    strings: [[/(?<!\$)\$*"""/, 'str', /.*?"""/y], [/\$?@"|@\$"/, 'str', /(?:[^"]|"")*"/y], [/\$?"(?:[^"\\]|\\.)*"/, 'str'], SQ],
    extra: [[/(?=#)(?<=^\s*)#\s*[a-z]+/, 'kw']],
  });

  const RUST = cLike({
    kw: 'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub '
      + 'ref return self Self static struct super trait type union unsafe use where while yield macro_rules bool char str '
      + 'i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64',
    con: 'true false',
    defs: 'fn struct enum trait type mod union impl',
    strings: [
      [/b?r#*"/, 'str', rawString],
      [/b?"/, 'str', DQ_LINES[2]],
      [/b?'(?:[^'\\]|\\(?:x[\da-fA-F]{2}|u\{[\da-fA-F]+\}|.))'/, 'str'],
      [/'[A-Za-z_]\w*(?!')/, 'var'],
    ],
    extra: [[/#!?\[(?:[^\]"]|"(?:[^"\\]|\\.)*")*\]?/, 'kw'], [/[A-Za-z_]\w*!(?=\s*[([{])/, 'fn']],
  });

  const SWIFT = cLike({
    kw: 'actor any as associatedtype async await break case catch class continue convenience default defer deinit do '
      + 'dynamic else enum extension fallthrough fileprivate final for func guard if import in indirect init inout internal '
      + 'is lazy let mutating nonisolated open operator optional override private protocol public repeat required rethrows '
      + 'return self Self some static struct subscript super switch throw throws try typealias unowned var weak where while',
    con: 'true false nil',
    defs: 'func class struct enum protocol extension actor typealias',
    strings: [[/(?<!#)#+"/, 'str', rawString], [/"""/, 'str', /(?:[^"\\]|\\.|"(?!""))*"""/y], SWIFT_DQ],
    extra: [ANNOTATION, [/#[a-zA-Z]+/, 'kw']],
  });

  const DART = cLike({
    kw: 'abstract as assert async await base break case catch class const continue covariant default deferred do dynamic '
      + 'else enum export extends extension external factory final finally for Function hide if implements import in '
      + 'interface is late library mixin new on operator part required rethrow return sealed show static super switch sync '
      + 'this throw try typedef var void when while with yield int double num bool',
    defs: 'class mixin enum extension typedef',
    strings: [TRIPLE_DQ, TRIPLE_SQ, DOLLAR_DQ, DOLLAR_SQ],
    extra: [ANNOTATION],
  });

  const PHP = language({
    rules: [
      [/<\?(?:php|=)?|\?>/, 'kw'],
      LINE_COMMENT,
      [/#(?!\[).*/, 'com'],
      BLOCK_COMMENT,
      // A heredoc ends at its name, which a ; or a ) may follow.
      [/<<<\s*['"]?[A-Za-z_]\w*['"]?/, 'kw', (text) => ({ end: new RegExp(`\\s*${HEREDOC_ID.exec(text.slice(1))[1]}(?!\\w)`, 'y'), cls: 'str', later: true })],
      DQ_LINES,
      // Not the apostrophe of a word in the HTML around the code, as Don't.
      [/(?<!\w|\?>)'/, 'str', SQ_LINES[2]],
      [/\$[A-Za-z_]\w*/, 'var'],
      NUMBER,
      IDENT,
    ],
    words: {
      kw: 'abstract and array as break callable case catch class clone const continue declare default do echo else elseif '
        + 'empty enddeclare endfor endforeach endif endswitch endwhile enum extends final finally fn for foreach function '
        + 'global goto if implements include include_once instanceof insteadof interface isset list match namespace new or '
        + 'print private protected public readonly require require_once return static switch throw trait try unset use var '
        + 'while xor yield int float bool string void mixed never iterable object self parent',
      con: 'true false null TRUE FALSE NULL',
    },
    defs: 'function class interface trait enum',
  });

  // A slash starts a regex of Ruby where a value may start.
  const RUBY_REGEX_AFTER = /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\b(?:when|if|unless|elsif|while|until|and|or|not|return))\s*$/;
  const RUBY = language({
    rules: [
      [/^=begin\b.*/, 'com', /=end\b.*/y],
      // A regex or a command may hold a #, which starts no comment there.
      [/\/(?:[^/\\]|\\.)+\/[imxounse]*/, (text, line, start) => RUBY_REGEX_AFTER.test(line.slice(0, start)) && 'tag'],
      [/`(?:[^`\\]|\\.)*`/, 'str'],
      HASH_COMMENT,
      [/<<[~-]?(?:'[A-Za-z_]\w*'|"[A-Za-z_]\w*"|[A-Z_]\w*)/, 'kw', heredoc],
      HASH_DQ,
      SQ,
      [/(?<!:):[A-Za-z_]\w*[?!]?/, 'con'],
      [/[A-Za-z_]\w*[?!]?:(?=\s)/, 'con'],
      [/@@?[A-Za-z_]\w*|\$[A-Za-z_]\w*/, 'var'],
      NUMBER,
      [/[A-Za-z_]\w*[?!]?/, WORD],
    ],
    words: {
      kw: 'BEGIN END alias and begin break case class def defined? do else elsif end ensure for if in module next not or redo '
        + 'rescue retry return self super then undef unless until when while yield require require_relative include extend '
        + 'attr_accessor attr_reader attr_writer private protected public raise',
      con: 'true false nil',
    },
    defs: 'def class module',
  });

  const LUA = language({
    rules: [[/--\[=*\[/, 'com', /.*?\]=*\]/y], [/--.*/, 'com'], [/\[=*\[/, 'str', /.*?\]=*\]/y], DQ, SQ, NUMBER, IDENT],
    words: {
      kw: 'and break do else elseif end for function goto if in local not or repeat return then until while',
      con: 'true false nil',
    },
    defs: 'function',
  });

  const GRAPHQL = language({
    rules: [HASH_COMMENT, TRIPLE_DQ, DQ, [/\$[A-Za-z_]\w*/, 'var'], ANNOTATION, NUMBER, [/[A-Za-z_]\w*(?=\s*:)/, null], IDENT],
    words: {
      kw: 'query mutation subscription fragment on type input enum interface union scalar schema extend implements directive repeatable',
      con: 'true false null',
    },
    defs: 'type input enum interface union scalar fragment query mutation subscription',
  });

  // ---------- which language a file is in ----------

  // BY_NAME is the language of a file by its whole name, in lower case.
  const BY_NAME = new Map();
  // BY_KIND is the language by extension, or by the name a fenced block of Markdown gives.
  const BY_KIND = new Map();
  const add = (map, lang, names) => {
    for (const name of names.split(' ')) map.set(name, lang);
  };
  add(BY_KIND, GO, 'go golang');
  add(BY_KIND, JS, 'js mjs cjs jsx javascript');
  add(BY_KIND, TS, 'ts mts cts typescript');
  add(BY_KIND, TSX, 'tsx');
  add(BY_KIND, PYTHON, 'py pyi pyw bzl star python python3');
  add(BY_KIND, SHELL, 'sh bash zsh ksh bats shell console shell-session');
  add(BY_KIND, YAML, 'yaml yml');
  add(BY_KIND, JSON_LANG, 'json jsonc json5 jsonl ndjson geojson webmanifest har');
  add(BY_KIND, SQL, 'sql psql pgsql ddl plpgsql postgres postgresql mysql sqlite');
  add(BY_KIND, MARKDOWN, 'md markdown mdx mkd');
  add(BY_KIND, MARKUP, 'html htm xhtml xml xsd xsl xslt svg plist csproj fsproj vbproj props targets resx wsdl vue svelte');
  add(BY_KIND, CSS, 'css');
  add(BY_KIND, SCSS, 'scss less');
  add(BY_KIND, HCL, 'tf tfvars hcl nomad terraform');
  add(BY_KIND, DOCKERFILE, 'dockerfile docker containerfile');
  add(BY_KIND, MAKEFILE, 'mk mak make makefile');
  add(BY_KIND, TOML, 'toml');
  add(BY_KIND, INI, 'ini cfg conf properties env dotenv editorconfig gitconfig gitmodules npmrc');
  add(BY_KIND, PROTO, 'proto protobuf');
  add(BY_KIND, HURL, 'hurl');
  add(BY_KIND, DIFF, 'diff patch');
  add(BY_KIND, JAVA, 'java');
  add(BY_KIND, KOTLIN, 'kt kts kotlin');
  add(BY_KIND, SCALA, 'scala sc sbt');
  add(BY_KIND, GROOVY, 'groovy gradle gvy');
  add(BY_KIND, C, 'c');
  add(BY_KIND, CPP, 'h cpp cc cxx c++ hpp hh hxx h++ ipp inl tpp');
  add(BY_KIND, CSHARP, 'cs csx csharp');
  add(BY_KIND, RUST, 'rs rust');
  add(BY_KIND, SWIFT, 'swift');
  add(BY_KIND, DART, 'dart');
  add(BY_KIND, PHP, 'php phtml');
  add(BY_KIND, RUBY, 'rb rake gemspec ru ruby');
  add(BY_KIND, LUA, 'lua');
  add(BY_KIND, GRAPHQL, 'graphql gql graphqls');
  add(BY_NAME, DOCKERFILE, 'dockerfile containerfile');
  add(BY_NAME, MAKEFILE, 'makefile gnumakefile');
  add(BY_NAME, GO_MOD, 'go.mod go.work');
  add(BY_NAME, GROOVY, 'jenkinsfile');
  add(BY_NAME, RUBY, 'gemfile rakefile vagrantfile podfile brewfile');
  add(BY_NAME, YAML, 'kustomization');
  add(BY_NAME, SHELL, '.bashrc .bash_profile .bash_aliases .zshrc .zprofile .zshenv .profile .envrc');
  add(BY_NAME, PYTHON, 'build build.bazel workspace workspace.bazel');
  add(BY_NAME, TOML, 'pipfile');
  add(BY_NAME, JSON_LANG, '.babelrc .eslintrc .prettierrc');

  const named = (name) => BY_KIND.get(name.toLowerCase()) || null;

  // languageOf is the language of a file by its path, or null for plain text.
  function languageOf(path) {
    const name = path.slice(path.lastIndexOf('/') + 1).replace(/"$/, '').toLowerCase();
    if (BY_NAME.has(name)) return BY_NAME.get(name);
    if (name.startsWith('dockerfile.') || name.startsWith('containerfile.')) return DOCKERFILE;
    if (name.startsWith('.env.')) return INI;
    const dot = name.lastIndexOf('.');
    return dot >= 0 ? named(name.slice(dot + 1)) : null;
  }

  return { languageOf, lex, paint };
})();

if (typeof module === 'object') module.exports = syntax;
