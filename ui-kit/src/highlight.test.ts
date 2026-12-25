import { describe, expect, it } from 'vitest';
import {
  canHighlight,
  HIGHLIGHT_LANGUAGES,
  highlight,
  MAX_HIGHLIGHT_CHARS,
  MAX_HIGHLIGHT_LINES,
  splitLines,
  TOKEN_CLASSES,
  type Run,
  type TokenClass,
} from './highlight';

/** The runs of one line as `[text, cls]` pairs, plain text as `[text]`. */
const pairs = (runs: Run[]) => runs.map((r) => (r.cls === undefined ? [r.text] : [r.text, r.cls]));

/** The class of the first run whose text is exactly `text` on line `line`. */
function clsOf(lines: Run[][], line: number, text: string): TokenClass | undefined | 'missing' {
  const run = lines[line]?.find((r) => r.text === text);
  return run === undefined ? 'missing' : run.cls;
}

/** The first way in which `lines` are not the lines of `want` cut into runs, or undefined. */
function deviationOf(lines: Run[][], want: string[]): string | undefined {
  if (lines.length !== want.length) return `${lines.length} lines instead of ${want.length}`;
  for (const [i, runs] of lines.entries()) {
    const at = `line ${i + 1} ${JSON.stringify(want[i])}`;
    const got = runs.map((r) => r.text).join('');
    if (got !== want[i]) return `${at}: the runs give ${JSON.stringify(got)}`;
    for (const r of runs) {
      if (r.text === '') return `${at}: an empty run`;
      if (r.cls !== undefined && !TOKEN_CLASSES.includes(r.cls)) {
        return `${at}: the unknown class ${JSON.stringify(r.cls)} on ${JSON.stringify(r.text)}`;
      }
    }
  }
  return undefined;
}

/**
 * The runs of every line put together give the lines of the text again. The deviation is searched without `expect` and
 * checked once: thousands of assertions per test cost far more than the tokenizers.
 */
function expectWhole(text: string, lang: string): Run[][] {
  const lines = highlight(text, lang);
  const found = deviationOf(lines, splitLines(text));
  const message = found === undefined ? undefined : `${lang}, ${found}, in the text ${JSON.stringify(text)}`;
  expect(message, message).toBeUndefined();
  return lines;
}

const SAMPLES: Record<string, string> = {
  json: '{\n  "name": "a \\"b\\" c",\n  "n": -1.5e3,\n  "ok": true,\n  "list": [null, 2]\n}\n',
  csv: 'name,count,note\nalpha,3,"a, b"\n"multi\nline",4.5,x\n',
  tsv: 'a\tb\n1\t"x\ty"\n',
  yaml: '# head\nkey: value # c\nlist:\n  - 1\n  - "two"\n  - &anchor yes\ntext: |\n  keep: this\n  as text\nnext: -5\n',
  toml: '[package]\nname = "x" # c\nversion = 1_000\ndate = 2026-12-01T10:00:00Z\ns = """\nmulti = 1\n"""\n[[bin]]\nok = true\n',
  ini: '; comment\n[section]\nkey = value\n',
  lua: 'local x = 1 -- c\n--[[ long\ncomment ]] local s = [==[\nstring ]] still\n]==]\nreturn "q\\"q", nil\n',
  log: '2026-12-01 10:00:00.123 ERROR boom "msg" code=42\n12:00:01 [warn] slow\nINFO level=debug done\n',
};

describe('highlight: the runs of a line give the line', () => {
  for (const [lang, text] of Object.entries(SAMPLES)) {
    it(lang, () => {
      expectWhole(text, lang);
    });
  }

  it('in every language, for text with odd characters, CR LF and characters outside the BMP', () => {
    const odd = 'a\r\n"unclosed\n\'\n[[\n--[==[\n"""\n\t  \n\u{1F600} x\u{1F600}y\n\\\n#\n';
    for (const lang of HIGHLIGHT_LANGUAGES) expectWhole(odd, lang);
  });

  it('in every language, for random text', () => {
    const alphabet = 'ab1 :-#=[]{}",\'\t.\\|>&*!;\n';
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    for (let round = 0; round < 40; round += 1) {
      const text = Array.from({ length: 200 }, () => alphabet[Math.floor(rand() * alphabet.length)]).join('');
      for (const lang of HIGHLIGHT_LANGUAGES) expectWhole(text, lang);
    }
  });
});

describe('highlight: the classes', () => {
  it('json: key, string, number, literal, punctuation', () => {
    const l = highlight(SAMPLES.json as string, 'json');
    expect(clsOf(l, 1, '"name"')).toBe('key');
    expect(clsOf(l, 1, '"a \\"b\\" c"')).toBe('string');
    expect(clsOf(l, 2, '-1.5e3')).toBe('number');
    expect(clsOf(l, 3, 'true')).toBe('literal');
    expect(clsOf(l, 0, '{')).toBe('punct');
  });

  it('csv: separators, quoted fields over lines, numbers', () => {
    const l = highlight(SAMPLES.csv as string, 'csv');
    expect(pairs(l[1] as Run[])).toEqual([['alpha'], [',', 'punct'], ['3', 'number'], [',', 'punct'], ['"a, b"', 'string']]);
    expect(clsOf(l, 2, '"multi')).toBe('string');
    expect(pairs(l[3] as Run[])[0]).toEqual(['line"', 'string']);
    expect(clsOf(l, 3, '4.5')).toBe('number');
  });

  it('tsv: the tab is the separator', () => {
    const l = highlight(SAMPLES.tsv as string, 'tsv');
    expect(pairs(l[1] as Run[])).toEqual([['1', 'number'], ['\t', 'punct'], ['"x\ty"', 'string']]);
  });

  it('yaml: comments, keys, anchors, literals, a block scalar, a negative number', () => {
    const l = highlight(SAMPLES.yaml as string, 'yaml');
    expect(clsOf(l, 0, '# head')).toBe('comment');
    expect(clsOf(l, 1, 'key')).toBe('key');
    expect(clsOf(l, 1, '# c')).toBe('comment');
    expect(clsOf(l, 4, '"two"')).toBe('string');
    expect(clsOf(l, 5, '&anchor')).toBe('keyword');
    expect(clsOf(l, 5, 'yes')).toBe('literal');
    // The lines of `text: |` are one string, `keep:` in it is no key.
    expect(pairs(l[7] as Run[])).toEqual([['  keep: this', 'string']]);
    expect(clsOf(l, 9, 'next')).toBe('key');
    expect(clsOf(l, 9, '-5')).toBe('number');
  });

  it('yaml: a # inside a word is no comment', () => {
    const l = highlight('a: b#c', 'yaml');
    expect(pairs(l[0] as Run[])).toEqual([['a', 'key'], [':', 'punct'], [' b#c']]);
  });

  it('toml: tables, keys, strings over lines, dates, numbers, literals', () => {
    const l = highlight(SAMPLES.toml as string, 'toml');
    expect(clsOf(l, 0, '[package]')).toBe('keyword');
    expect(clsOf(l, 1, 'name')).toBe('key');
    expect(clsOf(l, 1, '"x"')).toBe('string');
    expect(clsOf(l, 1, '# c')).toBe('comment');
    expect(clsOf(l, 2, '1_000')).toBe('number');
    expect(clsOf(l, 3, '2026-12-01T10:00:00Z')).toBe('time');
    // `multi = 1` is inside the string.
    expect(pairs(l[5] as Run[])).toEqual([['multi = 1', 'string']]);
    expect(clsOf(l, 7, '[[bin]]')).toBe('keyword');
    expect(clsOf(l, 8, 'true')).toBe('literal');
  });

  it('toml: dotted and quoted keys, inline tables', () => {
    const l = highlight('a.b = 1\n"c d" = 2\nt = { x = 1, y = "s" }', 'toml');
    expect(clsOf(l, 0, 'a')).toBe('key');
    expect(clsOf(l, 0, 'b')).toBe('key');
    expect(clsOf(l, 1, '"c d"')).toBe('key');
    expect(clsOf(l, 2, 'x')).toBe('key');
    expect(clsOf(l, 2, 'y')).toBe('key');
    expect(clsOf(l, 2, '"s"')).toBe('string');
  });

  it('ini: ; starts a comment', () => {
    const l = highlight(SAMPLES.ini as string, 'ini');
    expect(clsOf(l, 0, '; comment')).toBe('comment');
    expect(clsOf(l, 2, 'key')).toBe('key');
  });

  it('lua: keywords, literals, strings, long comments and long strings over lines', () => {
    const l = highlight(SAMPLES.lua as string, 'lua');
    expect(clsOf(l, 0, 'local')).toBe('keyword');
    expect(clsOf(l, 0, '1')).toBe('number');
    expect(clsOf(l, 0, '-- c')).toBe('comment');
    expect(clsOf(l, 1, '--[[ long')).toBe('comment');
    expect(clsOf(l, 2, 'comment ]]')).toBe('comment');
    expect(clsOf(l, 2, 'local')).toBe('keyword');
    // `]]` does not close a `[==[` string.
    expect(pairs(l[3] as Run[])).toEqual([['string ]] still', 'string']]);
    expect(clsOf(l, 4, ']==]')).toBe('string');
    expect(clsOf(l, 5, 'return')).toBe('keyword');
    expect(clsOf(l, 5, '"q\\"q"')).toBe('string');
    expect(clsOf(l, 5, 'nil')).toBe('literal');
  });

  it('lua: a [[ inside a string or a comment opens nothing', () => {
    const l = highlight('x = "[[" -- [[\ny = 1', 'lua');
    expect(pairs(l[0] as Run[]).slice(-2)).toEqual([[' '], ['-- [[', 'comment']]);
    expect(pairs(l[1] as Run[])).toEqual([['y '], ['=', 'punct'], [' '], ['1', 'number']]);
  });

  it('log: times, levels, strings, keys, numbers', () => {
    const l = highlight(SAMPLES.log as string, 'log');
    expect(clsOf(l, 0, '2026-12-01 10:00:00.123')).toBe('time');
    expect(clsOf(l, 0, 'ERROR')).toBe('error');
    expect(clsOf(l, 0, '"msg"')).toBe('string');
    expect(clsOf(l, 0, 'code')).toBe('key');
    expect(clsOf(l, 0, '42')).toBe('number');
    expect(clsOf(l, 1, '12:00:01')).toBe('time');
    expect(clsOf(l, 1, 'warn')).toBe('warn');
    expect(clsOf(l, 2, 'INFO')).toBe('info');
    expect(clsOf(l, 2, 'debug')).toBe('comment');
  });

  it('log: a dotted key, and a level before a full stop', () => {
    const l = highlight('app.db-pool=3 ERROR. done', 'log');
    expect(clsOf(l, 0, 'app.db-pool')).toBe('key');
    expect(clsOf(l, 0, 'ERROR')).toBe('error');
  });

  it('toml: a # or a """ inside a one-line string hides no multi-line string', () => {
    const hash = highlight('a = ["#", """x\ny"""]\nk = 1', 'toml');
    expect(pairs(hash[1] as Run[])[0]).toEqual(['y"""', 'string']);
    expect(clsOf(hash, 2, 'k')).toBe('key');
    const quotes = highlight('a = [\'"""\', """x\ny"""]\nk = 1', 'toml');
    expect(pairs(quotes[1] as Run[])[0]).toEqual(['y"""', 'string']);
    expect(clsOf(quotes, 2, 'k')).toBe('key');
  });

  it('ini: a """ in a ; comment opens nothing', () => {
    const l = highlight('; ex """\nkey = value', 'ini');
    expect(clsOf(l, 0, '; ex """')).toBe('comment');
    expect(clsOf(l, 1, 'key')).toBe('key');
  });

  it('yaml: a | in a comment opens no block', () => {
    const l = highlight('# see: |\nkey: 1', 'yaml');
    expect(clsOf(l, 1, 'key')).toBe('key');
    const after = highlight('a: b # c: |\n  key: 1', 'yaml');
    expect(clsOf(after, 1, 'key')).toBe('key');
  });

  it('an escaped U+2028, U+2029 or lone CR stays inside its string', () => {
    for (const sep of ['\u2028', '\u2029', '\r']) {
      const lua = highlight(`x = "\\${sep}[[" y\nz = 1`, 'lua');
      expect(clsOf(lua, 1, '1'), JSON.stringify(sep)).toBe('number');
      const json = highlight(`{"a\\${sep}b": 1}`, 'json');
      expect(json[0]?.[1]?.cls, JSON.stringify(sep)).toBe('key');
    }
  });

  it('log: a level word in small letters in running text is no level', () => {
    const l = highlight('an error happened', 'log');
    expect(clsOf(l, 0, 'error')).toBe('missing');
    expect(pairs(l[0] as Run[])).toEqual([['an error happened']]);
  });
});

describe('highlight: the fallback', () => {
  it('an unknown language gives one plain run per line, none for an empty line', () => {
    expect(highlight('a "b"\n\nc', 'cobol')).toEqual([[{ text: 'a "b"' }], [], [{ text: 'c' }]]);
    expect(highlight('x', 'plaintext')).toEqual([[{ text: 'x' }]]);
  });

  it('the language name is read without case and with its aliases', () => {
    expect(canHighlight('JSON')).toBe(true);
    expect(canHighlight('yml')).toBe(true);
    expect(canHighlight('jsonl')).toBe(true);
    expect(canHighlight('rust')).toBe(false);
    expect(highlight('true', ' Json ')[0]?.[0]?.cls).toBe('literal');
  });

  it('a text above the limit of characters is not coloured', () => {
    const big = `{"a": 1}${' '.repeat(MAX_HIGHLIGHT_CHARS)}`;
    const lines = highlight(big, 'json');
    expect(lines).toEqual([[{ text: big }]]);
  });

  it('a text above the limit of lines is not coloured', () => {
    const many = Array.from({ length: MAX_HIGHLIGHT_LINES + 1 }, () => 'true').join('\n');
    const lines = highlight(many, 'json');
    expect(lines[0]).toEqual([{ text: 'true' }]);
  });

  it('markup stays text: a <script> is a run like any other', () => {
    const text = '<script>alert(1)</script>';
    for (const lang of [...HIGHLIGHT_LANGUAGES, 'plaintext']) {
      expect(
        highlight(text, lang)[0]
          ?.map((r) => r.text)
          .join(''),
      ).toBe(text);
    }
  });
});

describe('highlight: long lines take linear time', () => {
  // Each case is a line that an expression with backtracking would take quadratic (or worse) time on.
  const N = 200_000;
  const cases: [string, string][] = [
    ['yaml', `a${' '.repeat(N)}`],
    ['yaml', `k${'x'.repeat(N)}`],
    ['toml', 'a'.repeat(N)],
    ['toml', `"${'a'.repeat(N)}`],
    ['json', `"${'\\"'.repeat(N / 2)}`],
    ['lua', '['.repeat(N)],
    ['lua', `"${'a'.repeat(N)}`],
    ['csv', '"'.repeat(N)],
    ['log', 'a'.repeat(N)],
    // Dotted words without `=`: a lookahead for `=` would scan the rest of the run from every word in it.
    ['log', 'a.'.repeat(N / 2)],
    ['log', 'a-b '.repeat(N / 4)],
    // Many multi-line strings on one line: the search for the next one starts where the last one ended.
    ['toml', '"""a"""'.repeat(N / 7)],
    ['ini', `k = ${"'''a''' ".repeat(N / 8)}`],
  ];
  for (const [lang, line] of cases) {
    it(`${lang}: ${JSON.stringify(line.slice(0, 6))}... (${line.length} characters)`, () => {
      const start = performance.now();
      const runs = highlight(line, lang)[0] ?? [];
      expect(runs.map((r) => r.text).join('')).toBe(line);
      expect(performance.now() - start).toBeLessThan(1500);
    });
  }
});
