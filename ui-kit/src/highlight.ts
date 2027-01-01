// Colours for the text of a file, as data: `highlight(text, lang)` cuts every line into runs `{ text, cls? }`, and the
// texts of a line's runs put together are the line. No HTML is made here (a page with Trusted Types takes no HTML
// string), the component that draws the runs (`CodeView.svelte`) sets each text as text, and the colour of a class is
// a token in `tokens.css` (`--tok-<cls>`). A language this module does not know, or a text above the limits, gives
// runs without a class: the text is shown, only not coloured. Small tokenizers of its own, one per language, no
// library: each looks at one line at a time with sticky expressions (no expression here can backtrack over more than
// the token it matches), and carries a small state from line to line where a token spans lines (a long string or
// comment of Lua, a multi-line string of TOML, a block scalar of YAML, a quoted field of CSV).
// No imports here: `web-kit/src/highlight.js` is made from this file (`web-kit/tools/from-ui-kit.mjs`), so run that after
// a change.

/** The classes a run can have; the colour of each is `--tok-<cls>` in `tokens.css`. */
export type TokenClass =
  | 'string'
  | 'number'
  | 'literal'
  | 'key'
  | 'keyword'
  | 'comment'
  | 'punct'
  | 'time'
  | 'error'
  | 'warn'
  | 'info';

export const TOKEN_CLASSES: readonly TokenClass[] = [
  'string',
  'number',
  'literal',
  'key',
  'keyword',
  'comment',
  'punct',
  'time',
  'error',
  'warn',
  'info',
];

/** A piece of a line; `cls` absent: plain text. */
export type Run = { text: string; cls?: TokenClass };

/** The languages that are coloured. Other names (and `plaintext`) give runs without a class. */
export const HIGHLIGHT_LANGUAGES = ['json', 'csv', 'tsv', 'yaml', 'toml', 'ini', 'lua', 'log'] as const;
export type HighlightLanguage = (typeof HIGHLIGHT_LANGUAGES)[number];

/** Above this many characters a text is not coloured (it is shown as it is). */
export const MAX_HIGHLIGHT_CHARS: number = 512 * 1024;
/** Above this many lines a text is not coloured. */
export const MAX_HIGHLIGHT_LINES = 20_000;

/** The lines of a text: split at `\n`, a `\r` before it is not part of the line. */
export function splitLines(text: string): string[] {
  return text.split(/\r?\n/);
}

/** True when `highlight` colours this language (its name as `languageForPath` gives it, or an alias such as `yml`). */
export function canHighlight(lang: string): boolean {
  return languageOf(lang) !== undefined;
}

const ALIASES: Readonly<Record<string, HighlightLanguage>> = {
  json: 'json',
  jsonc: 'json',
  jsonl: 'json',
  ndjson: 'json',
  csv: 'csv',
  tsv: 'tsv',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  ini: 'ini',
  lua: 'lua',
  log: 'log',
};

function languageOf(lang: string): HighlightLanguage | undefined {
  const key = lang.trim().toLowerCase();
  return Object.hasOwn(ALIASES, key) ? ALIASES[key] : undefined;
}

/**
 * The runs of every line of `text` in the language `lang`. Unknown language, more than `MAX_HIGHLIGHT_CHARS`
 * characters or more than `MAX_HIGHLIGHT_LINES` lines: one run without a class per line (none for an empty line).
 */
export function highlight(text: string, lang: string): Run[][] {
  const lines = splitLines(text);
  const language = languageOf(lang);
  if (language === undefined || text.length > MAX_HIGHLIGHT_CHARS || lines.length > MAX_HIGHLIGHT_LINES) {
    return lines.map(plain);
  }
  const tokenize = TOKENIZERS[language];
  let state: State = {};
  return lines.map((line) => {
    const out: Run[] = [];
    state = tokenize(line, state, out);
    return out;
  });
}

function plain(line: string): Run[] {
  return line === '' ? [] : [{ text: line }];
}

// ---------------------------------------------------------------------------------------------------------------
// The machinery: a state carried from line to line, a list of rules tried in order at each place of a line.

/** What a tokenizer carries to the next line. Every field is optional: `{}` is the state at the start of a text. */
type State = {
  /** Lua: inside a long string or comment of this level (the number of `=`). */
  long?: { level: number; cls: TokenClass };
  /** TOML: inside a multi-line string closed by this delimiter. */
  multi?: '"""' | "'''";
  /** YAML: inside a block scalar whose key sat at this indentation. */
  block?: number;
  /** CSV/TSV: inside a quoted field. */
  quoted?: boolean;
};

/** Add a run; next to a run of the same class it grows that run, an empty text adds nothing. */
function push(out: Run[], text: string, cls?: TokenClass): void {
  if (text === '') return;
  const last = out[out.length - 1];
  if (last !== undefined && last.cls === cls) {
    last.text += text;
    return;
  }
  out.push(cls === undefined ? { text } : { text, cls });
}

/**
 * The class of a match: a fixed class, none, or a function of the match and where it stands (`start` and `end` in
 * the line).
 */
type Classify = TokenClass | undefined | ((match: string, line: string, start: number, end: number) => TokenClass | undefined);

/** A rule: a sticky expression and the class of what it matches; `at`, when given, says where in the line it applies. */
type Rule = { re: RegExp; cls: Classify; at?: (line: string, i: number) => boolean };

function rule(re: RegExp, cls: Classify, at?: Rule['at']): Rule {
  if (!re.sticky) throw new Error(`a rule needs a sticky expression: ${re.source}`);
  return at === undefined ? { re, cls } : { re, cls, at };
}

/** Run the rules over `line` from `from` on; a place no rule matches is one plain character. */
function scan(line: string, rules: readonly Rule[], out: Run[], from = 0): void {
  let i = from;
  while (i < line.length) {
    let next = -1;
    for (const r of rules) {
      if (r.at !== undefined && !r.at(line, i)) continue;
      r.re.lastIndex = i;
      const m = r.re.exec(line);
      if (m === null || m[0] === '') continue;
      const end = i + m[0].length;
      push(out, m[0], typeof r.cls === 'function' ? r.cls(m[0], line, i, end) : r.cls);
      next = end;
      break;
    }
    if (next < 0) {
      // A whole code point, so a character outside the BMP is never cut in two.
      const cp = line.codePointAt(i) ?? 0;
      const width = cp > 0xffff ? 2 : 1;
      push(out, line.slice(i, i + width));
      next = i + width;
    }
    i = next;
  }
}

const SPACE = rule(/\s+/y, undefined);
// `[^]`, not `.`: an escape may stand before any character a line can hold (U+2028, U+2029, a lone CR).
const DQ_STRING = /"(?:[^"\\]|\\[^])*(?:"|\\?$)/y;
const SQ_STRING = /'(?:[^'\\]|\\[^])*(?:'|\\?$)/y;

// ---------------------------------------------------------------------------------------------------------------
// JSON (also JSON with comments, and JSON lines).

const JSON_RULES: readonly Rule[] = [
  SPACE,
  rule(/\/\/.*/y, 'comment'),
  rule(/"(?:[^"\\]|\\[^])*"(?=\s*:)/y, 'key'),
  rule(DQ_STRING, 'string'),
  rule(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y, 'number'),
  rule(/(?:true|false|null)\b/y, 'literal'),
  rule(/[{}[\],:]/y, 'punct'),
  rule(/[A-Za-z_$][\w$]*/y, undefined),
];

function json(line: string, state: State, out: Run[]): State {
  scan(line, JSON_RULES, out);
  return state;
}

// ---------------------------------------------------------------------------------------------------------------
// CSV and TSV: the separator is punctuation, a quoted field a string, a field that is a number a number. A quoted
// field may span lines.

const NUMBER_FIELD = /^\s*[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)(?:[eE][+-]?\d+)?\s*$/;

function delimited(sep: ',' | '\t') {
  return (line: string, state: State, out: Run[]): State => {
    let i = 0;
    let quoted = state.quoted === true;
    if (quoted) {
      const close = closeQuote(line, 0);
      if (close < 0) {
        push(out, line, 'string');
        return { quoted: true };
      }
      push(out, line.slice(0, close), 'string');
      i = close;
      quoted = false;
    }
    while (i < line.length) {
      const c = line[i];
      if (c === sep) {
        push(out, c, 'punct');
        i += 1;
      } else if (c === '"') {
        const close = closeQuote(line, i + 1);
        if (close < 0) {
          push(out, line.slice(i), 'string');
          return { quoted: true };
        }
        push(out, line.slice(i, close), 'string');
        i = close;
      } else {
        let end = line.indexOf(sep, i);
        if (end < 0) end = line.length;
        const field = line.slice(i, end);
        push(out, field, NUMBER_FIELD.test(field) ? 'number' : undefined);
        i = end;
      }
    }
    return {};
  };
}

/** The index after the quote that closes a field started before `from` (`""` is a quote inside it), or -1. */
function closeQuote(line: string, from: number): number {
  let i = from;
  for (;;) {
    const q = line.indexOf('"', i);
    if (q < 0) return -1;
    if (line[q + 1] === '"') {
      i = q + 2;
      continue;
    }
    return q + 1;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// YAML: keys, comments (a `#` at the start or after a space), quoted strings, numbers and the literals of a plain
// value, anchors, aliases and tags, and the lines of a block scalar (`|`, `>`) as one string.

const YAML_LITERAL = /^(?:true|false|null|yes|no|on|off|~)$/i;
const YAML_NUMBER = /^[+-]?(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$|^0x[0-9a-fA-F]+$|^0o[0-7]+$|^[+-]?\.(?:inf|Inf|INF)$|^\.(?:nan|NaN|NAN)$/;
const YAML_BLOCK_START = /:\s*[|>][-+0-9]*\s*(?:#.*)?$|^\s*(?:-\s+)?[|>][-+0-9]*\s*(?:#.*)?$/;

function yaml(line: string, state: State, out: Run[]): State {
  const indent = /^[ \t]*/.exec(line)?.[0].length ?? 0;
  if (state.block !== undefined) {
    if (line.trim() === '' || indent > state.block) {
      push(out, line, 'string');
      return state;
    }
  }
  // Where a key may stand: after the indentation and the dashes of list items.
  const keyAt = /^\s*(?:-\s+)*/.exec(line)?.[0].length ?? 0;
  const rules: Rule[] = [
    SPACE,
    rule(/#.*/y, 'comment', (l, i) => i === 0 || /\s/.test(l[i - 1] ?? '')),
    rule(/(?:---|\.\.\.)(?=\s|$)/y, 'punct', (_l, i) => i === 0),
    // The lazy part stops at the first `:` and looks one character on: linear in the line. Spaces before the colon
    // belong to the key.
    rule(/(?:"(?:[^"\\]|\\[^])*"|'(?:[^']|'')*'|[^\s#:"'[\]{},][^#:]*?)(?=:(?:\s|$))/y, 'key', (_l, i) => i === keyAt),
    rule(DQ_STRING, 'string'),
    rule(/'(?:[^']|'')*(?:'|$)/y, 'string'),
    rule(/[&*][^\s,[\]{}]+/y, 'keyword'),
    rule(/![^\s,[\]{}]*/y, 'keyword'),
    // A dash only as the mark of a list item (`-5` is a number).
    rule(/-(?=\s|$)/y, 'punct'),
    rule(/[:,[\]{}?|>]/y, 'punct'),
    rule(/[^\s,[\]{}]+(?:[ \t]+[^\s,[\]{}#][^\s,[\]{}]*)*/y, (m) =>
      YAML_LITERAL.test(m) ? 'literal' : YAML_NUMBER.test(m) ? 'number' : undefined,
    ),
  ];
  const start = out.length;
  scan(line, rules, out);
  // A `|` or `>` in a comment opens no block: the test sees the line without its comment.
  const code = out
    .slice(start)
    .filter((r) => r.cls !== 'comment')
    .map((r) => r.text)
    .join('');
  return YAML_BLOCK_START.test(code) ? { block: indent } : {};
}

// ---------------------------------------------------------------------------------------------------------------
// TOML (and INI, which also takes `;` for a comment): tables, keys, strings with the multi-line ones, dates and
// times, numbers, `true` and `false`.

const TOML_DATE = /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?|\d{2}:\d{2}:\d{2}(?:\.\d+)?/y;
const TOML_NUMBER = /[+-]?(?:0x[0-9a-fA-F_]+|0o[0-7_]+|0b[01_]+|inf\b|nan\b|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)/y;
/** The last character before `i` that is not a space, or undefined at the start of the line. */
function before(line: string, i: number): string | undefined {
  let j = i - 1;
  while (j >= 0 && (line[j] === ' ' || line[j] === '\t')) j -= 1;
  return j >= 0 ? line[j] : undefined;
}

/** True when a key may start at `i`: at the start of the line, after `{` or `,` of an inline table, after a `.`. */
function tomlKeyPlace(line: string, i: number): boolean {
  const c = before(line, i);
  return c === undefined || c === '{' || c === ',' || c === '.';
}

/** True when what ends at `end` is (a part of) a key: the next character after spaces is `=` (not `==`) or `.`. */
function tomlKeyAfter(line: string, end: number): boolean {
  let j = end;
  while (line[j] === ' ' || line[j] === '\t') j += 1;
  return (line[j] === '=' && line[j + 1] !== '=') || line[j] === '.';
}

function tomlKeyOr(other: TokenClass | undefined): Classify {
  return (_m, line, start, end) => (tomlKeyPlace(line, start) && tomlKeyAfter(line, end) ? 'key' : other);
}

function tomlRules(ini: boolean): readonly Rule[] {
  return [
    SPACE,
    rule(ini ? /[#;].*/y : /#.*/y, 'comment'),
    rule(/\[\[?[^\]]*\]\]?/y, 'keyword', (l, i) => before(l, i) === undefined),
    rule(DQ_STRING, tomlKeyOr('string')),
    rule(/'[^']*(?:'|$)/y, tomlKeyOr('string')),
    rule(TOML_DATE, 'time'),
    rule(TOML_NUMBER, 'number', (l, i) => !/[\w.]/.test(l[i - 1] ?? '')),
    rule(/[A-Za-z0-9_-]+/y, (m, line, start, end) =>
      tomlKeyPlace(line, start) && tomlKeyAfter(line, end)
        ? 'key'
        : m === 'true' || m === 'false'
          ? 'literal'
          : undefined,
    ),
    rule(/[[\]{}=,.]/y, 'punct'),
  ];
}

function toml(ini: boolean) {
  const rules = tomlRules(ini);
  return (line: string, state: State, out: Run[]): State => {
    let i = 0;
    if (state.multi !== undefined) {
      const close = line.indexOf(state.multi);
      if (close < 0) {
        push(out, line, 'string');
        return state;
      }
      i = close + 3;
      push(out, line.slice(0, i), 'string');
    }
    // A multi-line string that opens on this line and does not close on it.
    for (;;) {
      const open = multiOpen(line, i, ini);
      if (open === undefined) break;
      scanSegment(line, i, open.at, rules, out);
      const close = line.indexOf(open.quote, open.at + 3);
      if (close < 0) {
        push(out, line.slice(open.at), 'string');
        return { multi: open.quote };
      }
      push(out, line.slice(open.at, close + 3), 'string');
      i = close + 3;
    }
    scan(line, rules, out, i);
    return {};
  };
}

const TOML_LITERAL = /'[^']*(?:'|$)/y;

/**
 * The next `"""` or `'''` at or after `from` that opens a string: one pass over the line, past the one-line strings, and
 * none after the start of a comment (`#`, and `;` in INI). Undefined when there is none.
 */
function multiOpen(line: string, from: number, ini: boolean): { at: number; quote: '"""' | "'''" } | undefined {
  let i = from;
  while (i < line.length) {
    const c = line[i];
    if (c === '#' || (ini && c === ';')) return undefined;
    if (c === '"' || c === "'") {
      if (line.startsWith(c.repeat(3), i)) return { at: i, quote: c === '"' ? '"""' : "'''" };
      const re = c === '"' ? DQ_STRING : TOML_LITERAL;
      re.lastIndex = i;
      i += re.exec(line)?.[0].length ?? 1;
    } else {
      i += 1;
    }
  }
  return undefined;
}

/** Scan only `line[from, to)`. */
function scanSegment(line: string, from: number, to: number, rules: readonly Rule[], out: Run[]): void {
  if (to > from) scan(line.slice(0, to), rules, out, from);
}

// ---------------------------------------------------------------------------------------------------------------
// Lua: keywords, `nil`/`true`/`false`, numbers, strings, comments, and the long strings and comments (`[[`, `[==[`,
// `--[[`) that span lines.

const LUA_KEYWORDS = new Set([
  'and',
  'break',
  'do',
  'else',
  'elseif',
  'end',
  'for',
  'function',
  'goto',
  'if',
  'in',
  'local',
  'not',
  'or',
  'repeat',
  'return',
  'then',
  'until',
  'while',
]);
const LUA_LITERALS = new Set(['nil', 'true', 'false']);

const LUA_RULES: readonly Rule[] = [
  SPACE,
  rule(/--.*/y, 'comment'),
  rule(DQ_STRING, 'string'),
  rule(SQ_STRING, 'string'),
  rule(/0[xX][0-9a-fA-F]*(?:\.[0-9a-fA-F]*)?(?:[pP][+-]?\d+)?|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y, 'number'),
  rule(/[A-Za-z_]\w*/y, (m) => (LUA_KEYWORDS.has(m) ? 'keyword' : LUA_LITERALS.has(m) ? 'literal' : undefined)),
  rule(/::|\.\.\.?|[=~<>]=|<<|>>|\/\/|[-+*/%^#&~|<>=(){}[\];:,.]/y, 'punct'),
];

/** The opening of a long bracket at `at` (`[[`, `[==[`), as its level, or -1. */
function longOpen(line: string, at: number): number {
  const m = /\[(=*)\[/y;
  m.lastIndex = at;
  const r = m.exec(line);
  return r === null ? -1 : (r[1] ?? '').length;
}

function lua(line: string, state: State, out: Run[]): State {
  let i = 0;
  if (state.long !== undefined) {
    const closer = `]${'='.repeat(state.long.level)}]`;
    const close = line.indexOf(closer);
    if (close < 0) {
      push(out, line, state.long.cls);
      return state;
    }
    i = close + closer.length;
    push(out, line.slice(0, i), state.long.cls);
  }
  while (i < line.length) {
    // The next place where a long bracket could open: `[` or `--[`, outside a string or a comment. The rules take
    // everything before it.
    const start = nextLong(line, i);
    if (start === undefined) break;
    scanSegment(line, i, start.at, LUA_RULES, out);
    const closer = `]${'='.repeat(start.level)}]`;
    const close = line.indexOf(closer, start.bodyAt);
    if (close < 0) {
      push(out, line.slice(start.at), start.cls);
      return { long: { level: start.level, cls: start.cls } };
    }
    push(out, line.slice(start.at, close + closer.length), start.cls);
    i = close + closer.length;
  }
  scan(line, LUA_RULES, out, i);
  return {};
}

/** The next long string or comment at or after `from`, skipping strings and line comments; undefined if none. */
function nextLong(
  line: string,
  from: number,
): { at: number; bodyAt: number; level: number; cls: TokenClass } | undefined {
  let i = from;
  while (i < line.length) {
    const c = line[i];
    if (c === '"' || c === "'") {
      const re = c === '"' ? DQ_STRING : SQ_STRING;
      re.lastIndex = i;
      const m = re.exec(line);
      i += m?.[0].length ?? 1;
    } else if (c === '-' && line[i + 1] === '-') {
      const level = longOpen(line, i + 2);
      if (level < 0) return undefined; // a line comment: the rest of the line
      return { at: i, bodyAt: i + 4 + level, level, cls: 'comment' };
    } else if (c === '[') {
      const level = longOpen(line, i);
      if (level >= 0) return { at: i, bodyAt: i + 2 + level, level, cls: 'string' };
      i += 1;
    } else {
      i += 1;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Log lines: times and dates, the level (in capitals, or in small letters inside `[...]` or after `level=`), quoted
// strings, `key=` and numbers.

const LEVELS: Readonly<Record<string, TokenClass>> = {
  FATAL: 'error',
  PANIC: 'error',
  CRITICAL: 'error',
  CRIT: 'error',
  ERROR: 'error',
  ERR: 'error',
  WARNING: 'warn',
  WARN: 'warn',
  INFO: 'info',
  NOTICE: 'info',
  DEBUG: 'comment',
  TRACE: 'comment',
};

function logLevel(word: string, line: string, start: number, end: number): TokenClass | undefined {
  const upper = word.toUpperCase();
  if (!Object.hasOwn(LEVELS, upper)) return undefined;
  if (word === upper) return LEVELS[upper];
  const bracketed = line[start - 1] === '[' && line[end] === ']';
  const named = line.slice(Math.max(0, start - 6), start).toLowerCase() === 'level=';
  return bracketed || named ? LEVELS[upper] : undefined;
}

const LOG_RULES: readonly Rule[] = [
  SPACE,
  rule(
    /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?|\d{2}:\d{2}:\d{2}(?:[.,]\d+)?/y,
    'time',
  ),
  rule(DQ_STRING, 'string'),
  // One pass over a word: a key when `=` follows it, else perhaps a level (a lookahead in the expression would scan a
  // dotted run again from every word in it).
  rule(/[A-Za-z_]\w*(?:[.-]\w+)*/y, (m, line, start, end) =>
    line[end] === '=' ? 'key' : logLevel(m, line, start, end),
  ),
  rule(/\d+(?:\.\d+)?/y, 'number', (l, i) => !/\w/.test(l[i - 1] ?? '')),
  rule(/[[\](){}=:,|]/y, 'punct'),
];

function log(line: string, state: State, out: Run[]): State {
  scan(line, LOG_RULES, out);
  return state;
}

// ---------------------------------------------------------------------------------------------------------------

type Tokenizer = (line: string, state: State, out: Run[]) => State;

const TOKENIZERS: Readonly<Record<HighlightLanguage, Tokenizer>> = {
  json,
  csv: delimited(','),
  tsv: delimited('\t'),
  yaml,
  toml: toml(false),
  ini: toml(true),
  lua,
  log,
};
