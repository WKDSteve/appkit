// A text onto the clipboard in one of three formats, the same as `:Markdown copy html|plain|raw` of markdown.nvim:
//
// - `html`: rich text, the way a browser copies out of a rendered page: HTML beside the Markdown as plain text. A paste
//   into a ticket, a mail or a chat keeps links, lists and tables instead of showing `[text](url)`.
// - `plain`: the Markdown with every link written out as `text (url)`, for fields that take plain text only.
// - `raw`: the text as it is.
//
// The HTML is a string, but it only ever goes to the clipboard, never into the page: no sink of the DOM sees it. It is
// built from the reader's tree (`parseMarkdown`, markdown-it with `html: false`), so the text's own HTML stays text,
// every text is escaped, and a link keeps only an address `safeHref` took (http, https, mailto). The parser is about
// 100 kB: load this module when a copy is asked for, not at the start.

import { parseMarkdown, type Block, type Inline } from './markdown';

/** The formats of a copy: rich text, the links written out, or as it is. */
export type CopyFormat = 'html' | 'plain' | 'raw';

/** The formats in the order a choice offers them (the first is the default). */
export const COPY_FORMATS: readonly CopyFormat[] = ['html', 'plain', 'raw'];

/** Is `value` a format of a copy (a choice read back from storage)? */
export function isCopyFormat(value: unknown): value is CopyFormat {
  return value === 'html' || value === 'plain' || value === 'raw';
}

/** A line that opens or closes a fenced code block: three backticks or tildes after blanks (as markdown.nvim reads it). */
const FENCE = /^[\t\n\v\f\r ]*[`~][`~][`~]/;
/** The start of an inline link or image up to its `(`: a text without brackets, `!` before it for an image. */
const LINK_START = /!?\[([^[\]]*)\]\(/g;
/** A code span: as many backticks close it as opened it. */
const CODE_SPAN = /(`+)[\s\S]*?\1/g;
/** An autolink of a web address: `<https://…>`. */
const AUTOLINK = /<(https?:\/\/[^\t\n\v\f\r >]+)>/g;

/** `<x>` without its brackets, anything else as it is. */
function stripAngle(s: string): string {
  return /^<.+>$/s.test(s) ? s.slice(1, -1) : s;
}

/** The target of a link as written in its parentheses: without the brackets of `<target>` and without a title. */
function linkTarget(inner: string): string {
  const t = inner.trim();
  const angled = /^<([^>]*)>/.exec(t);
  if (angled) return angled[1] ?? '';
  return /^(\S+)\s+["'(]/.exec(t)?.[1] ?? t;
}

/** A piece of a line outside code with its links written out; a target may hold balanced parentheses. */
function writeOut(piece: string): string {
  let out = '';
  let from = 0;
  LINK_START.lastIndex = 0;
  for (let m = LINK_START.exec(piece); m; m = LINK_START.exec(piece)) {
    let depth = 1;
    let end = LINK_START.lastIndex;
    for (; end < piece.length && depth > 0; end += 1) {
      if (piece[end] === '(') depth += 1;
      else if (piece[end] === ')') depth -= 1;
    }
    if (depth !== 0) break;
    const to = linkTarget(piece.slice(LINK_START.lastIndex, end - 1));
    if (to === '') continue;
    const said = (m[1] ?? '').trim();
    out += piece.slice(from, m.index) + (said === '' || stripAngle(said) === to ? to : `${said} (${to})`);
    from = end;
    LINK_START.lastIndex = end;
  }
  return (out + piece.slice(from)).replace(AUTOLINK, '$1');
}

/** A line outside a fence with its links written out; code spans stay as they are. */
function plainLine(line: string): string {
  let out = '';
  let from = 0;
  CODE_SPAN.lastIndex = 0;
  for (let m = CODE_SPAN.exec(line); m; m = CODE_SPAN.exec(line)) {
    out += writeOut(line.slice(from, m.index)) + m[0];
    from = CODE_SPAN.lastIndex;
  }
  return out + writeOut(line.slice(from));
}

/**
 * The text with every inline Markdown link written out: `[text](target)` becomes `text (target)`, or the target alone
 * when the text is empty or the target itself (`<target>` too); an image `![alt](src)` the same. A link with an empty
 * target stays as it is. An autolink `<https://…>` loses its brackets. Fenced code blocks (``` or ~~~) stay as they are.
 * The rules of `plain_lines` in markdown.nvim (`:Markdown copy plain`), so the editor and the apps copy alike; line
 * ends (`\r\n` too) stay as they were.
 */
export function plainLinks(text: string): string {
  let inFence = false;
  return text
    .split('\n')
    .map((line) => {
      if (FENCE.test(line)) inFence = !inFence;
      if (inFence) return line;
      return plainLine(line);
    })
    .join('\n');
}

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** A text as HTML text or as the value of an attribute in double quotes. */
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

function inlinesHtml(items: readonly Inline[]): string {
  return items.map(inlineHtml).join('');
}

function inlineHtml(item: Inline): string {
  switch (item.t) {
    case 'text':
      return escapeHtml(item.text);
    case 'code':
      return `<code>${escapeHtml(item.text)}</code>`;
    case 'br':
      return '<br>';
    case 'em':
    case 'strong':
    case 'del':
      return `<${item.t}>${inlinesHtml(item.children)}</${item.t}>`;
    case 'link':
      // An address the reader refused (`javascript:`, a relative path) leaves the words without a link.
      return item.href === null ? inlinesHtml(item.children) : `<a href="${escapeHtml(item.href)}">${inlinesHtml(item.children)}</a>`;
    case 'image':
      // A picture of the text cannot go along: its description stands in for it, as in the reader.
      return escapeHtml(item.alt);
    case 'recording':
      // A path of the text's folder means nothing elsewhere: the words of the place stay.
      return inlinesHtml(item.children);
    case 'ref':
      // A route of the app means nothing outside it: its words stay; an address outside the app stays a link.
      return item.external === true ? `<a href="${escapeHtml(item.href)}">${inlinesHtml(item.children)}</a>` : inlinesHtml(item.children);
  }
}

/** A list item: its first paragraph without `<p>` (a tight list pastes without blank lines), the rest as blocks. */
function itemHtml(blocks: readonly Block[]): string {
  const [first, ...rest] = blocks;
  if (first?.t === 'p') return inlinesHtml(first.children) + blocksHtml(rest);
  return blocksHtml(blocks);
}

function blocksHtml(blocks: readonly Block[]): string {
  return blocks.map(blockHtml).join('');
}

function blockHtml(block: Block): string {
  switch (block.t) {
    case 'p':
      return `<p>${inlinesHtml(block.children)}</p>`;
    case 'h':
      return `<h${block.level}>${inlinesHtml(block.children)}</h${block.level}>`;
    case 'list': {
      const items = block.items.map((item) => `<li>${itemHtml(item)}</li>`).join('');
      if (!block.ordered) return `<ul>${items}</ul>`;
      return block.start === 1 ? `<ol>${items}</ol>` : `<ol start="${block.start}">${items}</ol>`;
    }
    case 'quote':
      return `<blockquote>${blocksHtml(block.children)}</blockquote>`;
    case 'pre':
      return `<pre><code>${escapeHtml(block.text.replace(/\n$/, ''))}</code></pre>`;
    case 'hr':
      return '<hr>';
    case 'table': {
      const head = block.head.length > 0 ? `<thead><tr>${block.head.map((cell) => `<th>${inlinesHtml(cell)}</th>`).join('')}</tr></thead>` : '';
      const rows = block.rows.map((row) => `<tr>${row.map((cell) => `<td>${inlinesHtml(cell)}</td>`).join('')}</tr>`).join('');
      return `<table>${head}<tbody>${rows}</tbody></table>`;
    }
  }
}

/**
 * The Markdown as HTML for the clipboard (rich text): never for the page, which draws with `Blocks`. A text over
 * `MAX_SOURCE` is read too (the page's limit is for drawing; a copy reads once, on a person's request).
 */
export function markdownHtml(text: string): string {
  return blocksHtml(parseMarkdown(text, { unlimited: true }));
}

/** What goes onto the clipboard: the plain text, and the rich text beside it (`html` only). */
export interface CopyPayload {
  text: string;
  html: string | null;
}

/** The text as it goes to the clipboard in `format`: `html` keeps the Markdown as the plain text beside the HTML. */
export function copyPayload(text: string, format: CopyFormat): CopyPayload {
  if (format === 'html') return { text, html: markdownHtml(text) };
  return { text: format === 'plain' ? plainLinks(text) : text, html: null };
}

/**
 * How a copy went: `copied` as asked, `text` only the plain text (the browser has no `ClipboardItem` or refused the
 * HTML; the Markdown went, so nothing is lost), `failed` nothing (no clipboard: a page not served securely, or refused).
 */
export type CopyResult = 'copied' | 'text' | 'failed';

/** The constructor of a clipboard item (the browser's `ClipboardItem`; a test hands in its own). */
export type ClipboardItemMaker = new (items: Record<string, Blob>) => ClipboardItem;

/**
 * Put `payload` onto `clipboard`: the rich text as one item with `text/html` and `text/plain` (where `ClipboardItem`
 * and `clipboard.write` exist: feature detection, not every browser in use has them), else the plain text alone.
 */
export async function writeCopy(
  clipboard: Partial<Pick<Clipboard, 'write' | 'writeText'>> | undefined,
  payload: CopyPayload,
  Item: ClipboardItemMaker | undefined = globalThis.ClipboardItem,
): Promise<CopyResult> {
  if (clipboard?.writeText === undefined) return 'failed';
  const writeText = clipboard.writeText.bind(clipboard);
  const plain = async (): Promise<boolean> => {
    try {
      await writeText(payload.text);
      return true;
    } catch {
      return false;
    }
  };
  if (payload.html === null) return (await plain()) ? 'copied' : 'failed';
  if (Item !== undefined && clipboard.write !== undefined) {
    try {
      const blob = (part: string, type: string) => new Blob([part], { type });
      await clipboard.write([new Item({ 'text/html': blob(payload.html, 'text/html'), 'text/plain': blob(payload.text, 'text/plain') })]);
      return 'copied';
    } catch {
      // A browser that refuses the HTML may still take the text.
    }
  }
  return (await plain()) ? 'text' : 'failed';
}
