// The formats of the Markdown toolbar on a text and its selection: what is put in, what is taken away again, and what
// is selected after it. `«` and `»` in a case mark the selection (one `|` a caret) before and after the change.
import { describe, expect, it } from 'vitest';
import { applyChange, formatMarkdown, formatOfKey, type MdFormat } from './markdownEdit';

/** Apply `format` to a text written with its selection (`«..»` or `|`), and write the result the same way. */
function run(marked: string, format: MdFormat): string {
  const caret = marked.indexOf('|');
  let text: string;
  let a: number;
  let b: number;
  if (caret >= 0) {
    text = marked.replace('|', '');
    a = caret;
    b = caret;
  } else {
    a = marked.indexOf('«');
    b = marked.indexOf('»') - 1;
    text = marked.replace('«', '').replace('»', '');
  }
  const change = formatMarkdown(text, a, b, format);
  const out = applyChange(text, change);
  if (change.start === change.end) return out.slice(0, change.start) + '|' + out.slice(change.start);
  return out.slice(0, change.start) + '«' + out.slice(change.start, change.end) + '»' + out.slice(change.end);
}

describe('marks around the selection', () => {
  it('bold, italic and code wrap the selection and keep it selected', () => {
    expect(run('a «word» b', 'bold')).toBe('a **«word»** b');
    expect(run('a «word» b', 'italic')).toBe('a _«word»_ b');
    expect(run('a «word» b', 'code')).toBe('a `«word»` b');
  });

  it('on a caret the marks go in with the caret between them', () => {
    expect(run('a | b', 'bold')).toBe('a **|** b');
  });

  it('the space a double click takes stays outside the marks', () => {
    expect(run('a «word »b', 'bold')).toBe('a **«word»** b');
  });

  it('the same format again takes the marks away, outside or inside the selection', () => {
    expect(run('a **«word»** b', 'bold')).toBe('a «word» b');
    expect(run('a «**word**» b', 'bold')).toBe('a «word» b');
    expect(run('a _«word»_ b', 'italic')).toBe('a «word» b');
    expect(run('a **|** b', 'bold')).toBe('a | b');
  });
});

describe('marks at the start of the lines', () => {
  it('a list mark goes before every line the selection touches, empty lines between stay empty', () => {
    expect(run('«one\n\ntwo»', 'bullet')).toBe('«- one\n\n- two»');
    expect(run('«one\ntwo\nthree»', 'numbered')).toBe('«1. one\n2. two\n3. three»');
    expect(run('«one\ntwo»', 'task')).toBe('«- [ ] one\n- [ ] two»');
    expect(run('«one»', 'quote')).toBe('«> one»');
  });

  it('only the touched lines: a selection that ends at the start of a line leaves that line', () => {
    expect(run('x\n«one\n»two', 'bullet')).toBe('x\n«- one»\ntwo');
  });

  it('a caret on a line keeps its place in the words', () => {
    expect(run('first\nsec|ond', 'heading')).toBe('first\n## sec|ond');
    expect(run('first\n## sec|ond', 'heading')).toBe('first\nsec|ond');
    expect(run('|', 'bullet')).toBe('- |');
  });

  it('the same format again takes the marks away; another list format replaces the old one', () => {
    expect(run('«- one\n- two»', 'bullet')).toBe('«one\ntwo»');
    expect(run('«- one\n- two»', 'numbered')).toBe('«1. one\n2. two»');
    expect(run('«1. one\n2. two»', 'task')).toBe('«- [ ] one\n- [ ] two»');
    expect(run('«- [x] done»', 'task')).toBe('«done»');
    expect(run('«- [x] done»', 'bullet')).toBe('«- done»');
  });

  it('the indentation of a line stays before the mark', () => {
    expect(run('«  one»', 'bullet')).toBe('«  - one»');
  });

  it('a heading takes the place of another heading level', () => {
    expect(run('«# Title»', 'heading')).toBe('«Title»');
    expect(run('«one\n# Title»', 'heading')).toBe('«## one\n## Title»');
  });
});

describe('a block of code', () => {
  it('puts the touched lines in a fence and selects them', () => {
    expect(run('a\n«x = 1\ny = 2»\nb', 'codeblock')).toBe('a\n```\n«x = 1\ny = 2»\n```\nb');
  });

  it('on an empty line it opens an empty block with the caret inside', () => {
    expect(run('|', 'codeblock')).toBe('```\n|\n```');
  });

  it('takes the fence away again', () => {
    expect(run('«```\nx = 1\n```»', 'codeblock')).toBe('«x = 1»');
  });
});

describe('a link', () => {
  it('the selection becomes the text and the address is selected to be typed', () => {
    expect(run('see «docs» now', 'link')).toBe('see [docs](«https://») now');
  });

  it('a selected address becomes the address, the caret waits for the text', () => {
    expect(run('«https://example.org/a»', 'link')).toBe('[|](https://example.org/a)');
  });

  it('on a caret the brackets go in with the caret inside', () => {
    expect(run('a |', 'link')).toBe('a [|](https://)');
  });
});

describe('the keys', () => {
  const key = (k: string, extra: Partial<KeyboardEvent> = {}) =>
    formatOfKey({ key: k, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, ...extra });
  it('Ctrl or Cmd with B, I, K; nothing else', () => {
    expect(key('b')).toBe('bold');
    expect(key('I')).toBe('italic');
    expect(key('k', { ctrlKey: false, metaKey: true })).toBe('link');
    expect(key('b', { shiftKey: true })).toBeNull();
    expect(key('b', { altKey: true })).toBeNull();
    expect(key('x')).toBeNull();
    expect(key('b', { ctrlKey: false })).toBeNull();
  });
});
