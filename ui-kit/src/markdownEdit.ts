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

const WRAPS: Partial<Record<MdFormat, string>> = { bold: '**', italic: '_', code: '`' };

/** The change that `format` makes to `text` with `start`..`end` selected (a caret when they are equal). */
export function formatMarkdown(text: string, start: number, end: number, format: MdFormat): MdChange {
  const a = Math.max(0, Math.min(start, end, text.length));
  const b = Math.min(text.length, Math.max(start, end));
  const mark = WRAPS[format];
  if (mark !== undefined) return wrap(text, a, b, mark);
  if (format === 'link') return link(text, a, b);
  if (format === 'codeblock') return codeBlock(text, a, b);
  return prefixLines(text, a, b, format);
}

/** Bold, italic, inline code: the marks around the selection, or taken away when they are there already. */
function wrap(text: string, a: number, b: number, mark: string): MdChange {
  // A selection that took the space after a word (a double click) keeps it outside the marks.
  let end = b;
  while (end > a && /\s/.test(text[end - 1] ?? '')) end -= 1;
  let start = a;
  while (start < end && /\s/.test(text[start] ?? '')) start += 1;
  const inner = text.slice(start, end);
  const n = mark.length;
  // The marks just outside the selection: taken away.
  if (text.slice(start - n, start) === mark && text.slice(end, end + n) === mark && start - n >= 0) {
    return { from: start - n, to: end + n, insert: inner, start: start - n, end: end - n };
  }
  // The marks at both ends inside the selection: taken away.
  if (inner.length >= 2 * n && inner.startsWith(mark) && inner.endsWith(mark)) {
    const bare = inner.slice(n, inner.length - n);
    return { from: start, to: end, insert: bare, start, end: start + bare.length };
  }
  return { from: start, to: end, insert: mark + inner + mark, start: start + n, end: end + n };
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
  const from = text.lastIndexOf('\n', a - 1) + 1;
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
