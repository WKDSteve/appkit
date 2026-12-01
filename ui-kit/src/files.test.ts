import { describe, expect, it } from 'vitest';
import {
  fileKind,
  fileViewLabels,
  isNumberCell,
  languageForPath,
  MAX_TABLE_CELLS,
  MAX_TABLE_COLUMNS,
  parseDelimited,
  safeFileUrl,
} from './files';
import { kitTexts, lookup } from './i18n';

describe('fileKind', () => {
  it.each([
    ['a.png', 'image', 'image/png'],
    ['dir/b.SVG', 'image', 'image/svg+xml'],
    ['c.pdf', 'pdf', 'application/pdf'],
    ['plan.html', 'html', 'text/html'],
    ['d.HTM', 'html', 'text/html'],
    ['report.md', 'markdown', null],
    ['data.csv', 'table', null],
    ['data.tsv', 'table', null],
    ['x.json', 'text', null],
    ['run.log', 'text', null],
    ['notes.txt', 'text', null],
    ['init.lua', 'text', null],
    ['Makefile', 'text', null],
    ['LICENSE', 'text', null],
    ['.gitignore', 'text', null],
    ['a.docx', 'office', null],
    ['a.zip', 'archive', null],
    ['a.bin', 'other', null],
    ['noext', 'other', null],
  ])('%s is %s', (name, kind, mime) => {
    const k = fileKind(name);
    expect(k.kind).toBe(kind);
    expect(k.mime).toBe(mime);
  });

  it('takes the extension of the last part only, in small letters', () => {
    expect(fileKind('a.png/b.txt')).toMatchObject({ kind: 'text', ext: 'txt' });
    expect(fileKind('C:\\x.y\\Z.JSON')).toMatchObject({ kind: 'text', ext: 'json', lang: 'json' });
  });
});

describe('languageForPath', () => {
  it.each([
    ['a.json', 'json'],
    ['a.jsonl', 'json'],
    ['a.yml', 'yaml'],
    ['a.toml', 'toml'],
    ['a.ini', 'ini'],
    ['a.lua', 'lua'],
    ['a.log', 'log'],
    ['a.csv', 'csv'],
    ['a.rs', 'rust'],
    ['Dockerfile', 'dockerfile'],
    ['a.unknown', 'plaintext'],
    ['noext', 'plaintext'],
  ])('%s is %s', (path, lang) => {
    expect(languageForPath(path)).toBe(lang);
  });
});

describe('parseDelimited', () => {
  it('reads quoted fields with the separator, line breaks and doubled quotes', () => {
    const { rows, truncated } = parseDelimited('a,b,c\n1,"x, y","say ""hi"""\n2,"two\nlines",\n', ',');
    expect(rows).toEqual([
      ['a', 'b', 'c'],
      ['1', 'x, y', 'say "hi"'],
      ['2', 'two\nlines', ''],
    ]);
    expect(truncated).toBe(false);
  });

  it('takes CR LF, a missing final line break and tabs', () => {
    expect(parseDelimited('a\tb\r\n1\t2', '\t').rows).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('a quote inside an unquoted field is part of it', () => {
    expect(parseDelimited('a"b,c', ',').rows).toEqual([['a"b', 'c']]);
  });

  it('stops after maxRows rows and says that there was more', () => {
    const r = parseDelimited('1\n2\n3\n4\n', ',', 2);
    expect(r.rows).toEqual([['1'], ['2']]);
    expect(r.truncated).toBe(true);
    expect(parseDelimited('1\n2\n', ',', 2).truncated).toBe(false);
  });

  it('an empty text has no rows', () => {
    expect(parseDelimited('', ',').rows).toEqual([]);
  });

  it('reads at most maxColumns fields of a row and says that a row had more', () => {
    const r = parseDelimited('a,b,c\n1,2\n', ',', 10, 2);
    expect(r.rows).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(r.columnsTruncated).toBe(true);
    expect(parseDelimited('a,b\n', ',', 10, 2).columnsTruncated).toBe(false);
  });

  it('stops after maxCells cells, so a wide first row cannot make a huge table', () => {
    const wide = `${','.repeat(250_000)}\n${'x\n'.repeat(5000)}`;
    const r = parseDelimited(wide, ',');
    expect(r.rows[0]).toHaveLength(MAX_TABLE_COLUMNS);
    expect(r.columnsTruncated).toBe(true);
    const cells = r.rows.reduce((n, row) => n + row.length, 0);
    expect(cells).toBeLessThanOrEqual(MAX_TABLE_CELLS);
    const tall = parseDelimited('a,b,c,d,e\n'.repeat(30_000), ',', 50_000, 100, 1000);
    expect(tall.rows).toHaveLength(200);
    expect(tall.truncated).toBe(true);
  });
});

describe('isNumberCell', () => {
  it.each(['1', ' -2.5 ', '3,5', '.5', '1e3', '12 %', '7%'])('%s is a number', (cell) => {
    expect(isNumberCell(cell)).toBe(true);
  });
  it.each(['', 'x', '1 2', '1x', '%', '1.2.3'])('%s is none', (cell) => {
    expect(isNumberCell(cell)).toBe(false);
  });
  it('takes linear time on a long cell of spaces', () => {
    const start = performance.now();
    expect(isNumberCell(`1${' '.repeat(200_000)}x`)).toBe(false);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('safeFileUrl', () => {
  it('takes http(s), blob: and paths of the page', () => {
    for (const url of ['https://x.example/a.png', 'http://127.0.0.1:1/f', 'blob:https://x/1', '/api/file?p=a', 'f.png']) {
      expect(safeFileUrl(url, 'pdf')).toBe(url);
    }
  });

  it('takes a data: URL only for a picture', () => {
    expect(safeFileUrl('data:image/png;base64,AAAA', 'image')).toBe('data:image/png;base64,AAAA');
    expect(safeFileUrl('data:image/png;base64,AAAA', 'pdf')).toBeUndefined();
    expect(safeFileUrl('data:text/html,<b>x</b>', 'image')).toBeUndefined();
  });

  it('refuses an address of another host without a scheme', () => {
    for (const url of ['//evil.example/x.png', ' //evil.example/x.png', '/\\evil.example/x.png', '\\\\evil\\share\\x.png']) {
      expect(safeFileUrl(url, 'image'), url).toBeUndefined();
    }
  });

  it('refuses javascript: and other schemes', () => {
    for (const url of ['javascript:alert(1)', ' JavaScript:alert(1)', 'vbscript:x', 'file:///c:/x', 'ftp://x/y']) {
      expect(safeFileUrl(url, 'html')).toBeUndefined();
    }
  });
});

describe('fileViewLabels', () => {
  it('finds every word in both languages of the kit', () => {
    for (const dict of [kitTexts.en, kitTexts.de]) {
      const labels = fileViewLabels((key) => lookup(dict, key));
      for (const [name, text] of Object.entries(labels)) {
        expect(text, name).not.toMatch(/^kit\./);
      }
    }
  });
});
