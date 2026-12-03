// Markdown formatting of a plain text field: what a button of the toolbar (MarkdownToolbar.svelte) or a key does to the
// text and its selection. Pure functions: the text, the selection and the format in; one change out (a range of the
// text, what replaces it, and the selection after it). The field stays Markdown text; nothing here renders it.

/** The formats of the toolbar, in its order. */
export const MD_FORMATS = [
  'bold',
  'italic',
  'heading',
  'bullet',
  'numbered',
  'task',
  'code',
  'codeblock',
  'link',
  'quote',
] as const;
export type MdFormat = (typeof MD_FORMATS)[number];

/**
 * One change of the text: `text.slice(from, to)` is replaced by `insert`; afterwards `start`..`end` is selected (offsets
 * in the new text). Kept as a range, not as the whole new text, so that the field can replace just that range and the
 * browser's own undo takes it back.
 */
export interface MdChange {
  from: number;
  to: number;
  insert: string;
  start: number;
  end: number;
}

/** The text after `change`. */
export function applyChange(text: string, change: MdChange): string {
  return text.slice(0, change.from) + change.insert + text.slice(change.to);
}

/** The change that `format` makes to `text` with `start`..`end` selected (a caret when they are equal). */
export function formatMarkdown(text: string, start: number, end: number, format: MdFormat): MdChange {
  const a = Math.max(0, Math.min(start, end, text.length));
  const b = Math.min(text.length, Math.max(start, end));
  if (format === 'bold' || format === 'italic') return emphasis(text, a, b, format === 'bold' ? 2 : 1);
  if (format === 'code') return codeSpan(text, a, b);
  if (format === 'link') return link(text, a, b);
  if (format === 'codeblock') return codeBlock(text, a, b);
  return prefixLines(text, a, b, format);
}

/** The selection without the white space at its ends: a double click takes the space after a word, it stays outside. */
function trimmed(text: string, a: number, b: number): { start: number; end: number } {
  let end = b;
  while (end > a && /\s/.test(text[end - 1] ?? '')) end -= 1;
  let start = a;
  while (start < end && /\s/.test(text[start] ?? '')) start += 1;
  return { start, end };
}

/** How many `ch` stand in a row in `text` from `at` on (`step` 1) or just before `at` (`step` -1). */
function runOf(text: string, at: number, ch: string, step: 1 | -1): number {
  let n = 0;
  let i = step === 1 ? at : at - 1;
  while (i >= 0 && i < text.length && text[i] === ch) {
    n += 1;
    i += step;
  }
  return n;
}

/** The lengths of all runs of `ch` in `text`. */
function runsOf(text: string, ch: string): number[] {
  const runs: number[] = [];
  for (let i = 0; i < text.length; ) {
    const n = runOf(text, i, ch, 1);
    if (n > 0) {
      runs.push(n);
      i += n;
    } else i += 1;
  }
  return runs;
}

const WORD = /[\p{L}\p{N}]/u;

/**
 * Bold (`n` 2) and italic (`n` 1): `**`/`*` around the selection, or taken away when they are there already. Written
 * with `*`, since an `_` inside a word (`foo_bar_baz`) is no emphasis in CommonMark; an existing `__x__`/`_x_` is taken
 * away too. A run of marks counts as bold from two on and as italic when its length is odd (`***x***` is both), so
 * italic does not take one `_` off `__x__`. Marks inside the selection are only taken away when the part between them
 * holds no further mark of that kind (`**a** b **c**` is two bold words, not one).
 */
function emphasis(text: string, a: number, b: number, n: 1 | 2): MdChange {
  const { start, end } = trimmed(text, a, b);
  const inner = text.slice(start, end);
  const has = (run: number): boolean => (n === 2 ? run >= 2 : run % 2 === 1);
  // An `_` that touches a letter or a digit outside is inside a word: no emphasis.
  const flanked = (ch: string, before: number, after: number): boolean =>
    ch !== '_' || (!WORD.test(text[before - 1] ?? '') && !WORD.test(text[after] ?? ''));
  for (const ch of ['*', '_']) {
    // The marks just outside the selection.
    const left = runOf(text, start, ch, -1);
    const right = runOf(text, end, ch, 1);
    if (has(Math.min(left, right)) && flanked(ch, start - left, end + right)) {
      return { from: start - n, to: end + n, insert: inner, start: start - n, end: end - n };
    }
  }
  for (const ch of ['*', '_']) {
    // The marks at both ends inside the selection.
    let left = runOf(inner, 0, ch, 1);
    let right = runOf(inner, inner.length, ch, -1);
    if (left === inner.length) {
      // Nothing but marks (`****`): half of them open, half close.
      if (left % 2 === 1) continue;
      left = right = left / 2;
    }
    if (!has(Math.min(left, right)) || !flanked(ch, start, end)) continue;
    if (runsOf(inner.slice(left, inner.length - right), ch).some(has)) continue;
    const bare = inner.slice(n, inner.length - n);
    return { from: start, to: end, insert: bare, start, end: start + bare.length };
  }
  const mark = '*'.repeat(n);
  return { from: start, to: end, insert: mark + inner + mark, start: start + n, end: end + n };
}

/**
 * Inline code: a CommonMark code span around the selection, or taken away when it is one already. The fence is one
 * backtick longer than the longest run of backticks inside, and a space pads the content when it starts or ends with a
 * backtick (`` a`b `` stays one span: ``` ``a`b`` ```, `` `a `` becomes ``` `` `a `` ```); the selection stays on the
 * content.
 */
function codeSpan(text: string, a: number, b: number): MdChange {
  const { start, end } = trimmed(text, a, b);
  const inner = text.slice(start, end);
  const runs = runsOf(inner, '`');
  const edged = inner.startsWith('`') || inner.endsWith('`');
  // A span just outside the selection: fences of the same length, padded when the content needs it, and no run of that
  // length inside (it would close the span early).
  const pad = edged && text[start - 1] === ' ' && text[end] === ' ' ? 1 : 0;
  const left = runOf(text, start - pad, '`', -1);
  const right = runOf(text, end + pad, '`', 1);
  if (left > 0 && left === right && !runs.includes(left) && (pad === 1 || !edged)) {
    const cut = left + pad;
    return { from: start - cut, to: end + cut, insert: inner, start: start - cut, end: end - cut };
  }
  // A whole span selected: the same fence at both ends, no run of that length between them.
  const open = runOf(inner, 0, '`', 1);
  const close = runOf(inner, inner.length, '`', -1);
  if (open > 0 && open === close && open + close < inner.length) {
    let core = inner.slice(open, inner.length - close);
    if (!runsOf(core, '`').includes(open)) {
      if (core.length >= 2 && core.startsWith(' ') && core.endsWith(' ') && core.trim() !== '') core = core.slice(1, -1);
      return { from: start, to: end, insert: core, start, end: start + core.length };
    }
  }
  const fence = '`'.repeat(Math.max(0, ...runs) + 1);
  const space = edged ? ' ' : '';
  const insert = fence + space + inner + space + fence;
  const at = start + fence.length + space.length;
  return { from: start, to: end, insert, start: at, end: at + inner.length };
}

/** A link: the selection becomes its text and the address is selected to be typed; a selected address becomes the address. */
function link(text: string, a: number, b: number): MdChange {
  const inner = text.slice(a, b);
  if (/^https?:\/\/\S+$/.test(inner)) {
    return { from: a, to: b, insert: `[](${inner})`, start: a + 1, end: a + 1 };
  }
  const url = 'https://';
  const insert = `[${inner}](${url})`;
  if (inner === '') return { from: a, to: b, insert, start: a + 1, end: a + 1 };
  const at = a + inner.length + 3;
  return { from: a, to: b, insert, start: at, end: at + url.length };
}

/** The whole lines the selection touches: a selection that ends at the start of a line does not take that line. */
function lineRange(text: string, a: number, b: number): { from: number; to: number } {
  // `lastIndexOf` from -1 still looks at offset 0: a text that starts with a line break would take the second line.
  const from = a === 0 ? 0 : text.lastIndexOf('\n', a - 1) + 1;
  let last = b;
  if (b > a && text[b - 1] === '\n') last = b - 1;
  const next = text.indexOf('\n', Math.max(last, from));
  return { from, to: next === -1 ? text.length : next };
}

/** A block of code: the lines in a fence, or the fence taken away when the lines are one already. */
function codeBlock(text: string, a: number, b: number): MdChange {
  const { from, to } = lineRange(text, a, b);
  const block = text.slice(from, to);
  const lines = block.split('\n');
  if (lines.length >= 2 && /^```/.test(lines[0] ?? '') && /^```\s*$/.test(lines[lines.length - 1] ?? '')) {
    const inner = lines.slice(1, -1).join('\n');
    return { from, to, insert: inner, start: from, end: from + inner.length };
  }
  const insert = '```\n' + block + '\n```';
  return { from, to, insert, start: from + 4, end: from + 4 + block.length };
}

/** What marks a line as each of the line formats, with the indentation before it. */
const LINE_MARKS: Record<string, RegExp> = {
  heading: /^(\s*)#{1,6} /,
  task: /^(\s*)[-*+] \[[ xX]\] /,
  bullet: /^(\s*)[-*+] (?!\[[ xX]\] )/,
  numbered: /^(\s*)\d+[.)] /,
  quote: /^(\s*)> ?/,
};
/** The list marks a line can carry; a new list format takes the old one away first. */
const LIST_MARKS = [LINE_MARKS.task!, LINE_MARKS.bullet!, LINE_MARKS.numbered!];

/** Heading, lists, quote: a mark at the start of every line the selection touches, or taken away when all have it. */
function prefixLines(text: string, a: number, b: number, format: MdFormat): MdChange {
  const { from, to } = lineRange(text, a, b);
  const lines = text.slice(from, to).split('\n');
  const own = LINE_MARKS[format]!;
  // Empty lines between the lines of a selection stay empty; a single empty line gets the mark.
  const counted = lines.length === 1 ? lines : lines.filter((line) => line.trim() !== '');
  const all = counted.length > 0 && counted.every((line) => own.test(line));
  let n = 0;
  const next = lines.map((line) => {
    if (lines.length > 1 && line.trim() === '') return line;
    if (all) return line.replace(own, '$1');
    let bare = line;
    if (format === 'heading') bare = bare.replace(LINE_MARKS.heading!, '$1');
    else if (format === 'quote') bare = bare.replace(LINE_MARKS.quote!, '$1');
    else for (const mark of LIST_MARKS) bare = bare.replace(mark, '$1');
    const indent = /^\s*/.exec(bare)?.[0] ?? '';
    n += 1;
    const prefix = format === 'heading' ? '## ' : format === 'bullet' ? '- ' : format === 'numbered' ? `${n}. ` : format === 'task' ? '- [ ] ' : '> ';
    return indent + prefix + bare.slice(indent.length);
  });
  const insert = next.join('\n');
  // A caret on one line stays where it was in the words of that line; a selection takes the whole lines.
  if (a === b && lines.length === 1) {
    const caret = Math.max(from, Math.min(from + insert.length, a + insert.length - (to - from)));
    return { from, to, insert, start: caret, end: caret };
  }
  return { from, to, insert, start: from, end: from + insert.length };
}

/**
 * Make `change` in the field and select what it says. The range is replaced through the editing command of the browser
 * (`insertText`, `delete`), so that Ctrl+Z takes the step back like one typed; it fires `input` itself. Where the command
 * is missing or did something else (jsdom, a browser that dropped it), the text is set with `setRangeText` and an
 * `input` event is sent, so that a bound value follows; the browser's undo then does not know the step.
 */
export function applyToField(field: HTMLTextAreaElement | HTMLInputElement, change: MdChange): void {
  const before = field.value;
  const wanted = applyChange(before, change);
  field.focus();
  // Nothing to replace: `delete` on a caret would take the character before it.
  if (change.from === change.to && change.insert === '') {
    field.setSelectionRange(change.start, change.end);
    return;
  }
  field.setSelectionRange(change.from, change.to);
  let done = false;
  try {
    // The command is deprecated but still the only way into the undo history of a text field (no replacement exists).
    done = change.insert === '' ? document.execCommand('delete') : document.execCommand('insertText', false, change.insert);
  } catch {
    done = false;
  }
  if (!done || field.value !== wanted) {
    if (field.value !== before) field.value = before;
    field.setRangeText(change.insert, change.from, change.to, 'end');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
  field.setSelectionRange(change.start, change.end);
}

/** The format a key of the field stands for (Ctrl or Cmd with B, I, K), or null. */
export function formatOfKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): MdFormat | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return null;
  const key = event.key.toLowerCase();
  return key === 'b' ? 'bold' : key === 'i' ? 'italic' : key === 'k' ? 'link' : null;
}
