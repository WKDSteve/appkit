// Markdown of an untrusted text, read into a small tree and drawn by components.
//
// The body is untrusted. It never becomes an HTML string: markdown-it (with
// `html: false`) gives tokens, the tokens become this tree, and Svelte makes
// elements from the tree. There is no sink an attacker's text could reach,
// so there is nothing for a sanitizer to miss (and Trusted Types can stay
// strict: the page creates no HTML of its own).

import MarkdownIt from 'markdown-it';

export type Inline =
  | { t: 'text'; text: string }
  | { t: 'code'; text: string }
  | { t: 'br' }
  | { t: 'em' | 'strong' | 'del'; children: Inline[] }
  | { t: 'link'; href: string | null; host: string | null; children: Inline[] }
  // `src` is there only when the reader was asked for the images of a container (`assets`) and the address is a
  // file below its `assets/` folder; it is a path, never a URL: the app turns it into the address it draws.
  | { t: 'image'; alt: string; src?: string }
  // A place in a recording below `assets/` (`ParseOptions.recordings`): the file as a path, never a URL, and the second
  // to begin at. The page opens its player there; `children` are the words of the link.
  | { t: 'recording'; file: string; start: number; children: Inline[] }
  // A reference the app knows (`ParseOptions.refs`): a task, a rule, another document. `href` is a route of the app
  // (`#task=…`), never an address elsewhere; `children` is what stood there (a code span stays code).
  | RefInline;

/** A reference of the app in the text: drawn as a link to the app's own route. */
export interface RefInline {
  t: 'ref';
  /** The app's word for what it leads to (`task`, `rule`, `report`, …); the kit only hands it on. */
  kind: string;
  /** A route of the app: a fragment `#…`; with `external`, an `https://` address outside the app (a new tab). */
  href: string;
  /** The app asked for an address outside it (`RefTarget.external`): drawn as a link to a new tab, no `onref`. */
  external?: true;
  children: Inline[];
}

/** Where a raw string of a reference was found: a word of the text, a code span, the address of a link. */
export type RefWhere = 'text' | 'code' | 'link';

/** What the app makes of a raw string: the kind and the route, or `null` (it stays what it is). */
export interface RefTarget {
  kind: string;
  href: string;
  /**
   * The target is an address outside the app (a commit on its forge): `href` must then be an absolute `https://`
   * address without user or password, else the reference is dropped. Without it, `href` must be a fragment.
   */
  external?: boolean;
}

/** How a text is read. */
export interface ParseOptions {
  /**
   * Keep the address of an image that names a file below `assets/` of the text's own folder (`assets/x.svg`), so
   * the page can draw it from the app. Every other address (a URL, `data:`, an absolute path, `..`) stays what it
   * is without this option: the description, as text.
   */
  assets?: boolean;
  /**
   * Read a link to a recording below `assets/` of the text's own folder (`assets/videos/x.webm#t=312`) as a place in
   * it. Without this option such a link is what every relative link is: its words.
   */
  recordings?: boolean;
  /**
   * Read a text over `MAX_SOURCE` too, instead of returning it as one preformatted block. The limit keeps the page
   * from hanging while it reads what it draws; a copy to the clipboard is asked for by a person and reads once, so it
   * sets this (`markdownHtml`). The page never does.
   */
  unlimited?: boolean;
  /**
   * The references of the app: asked for each code span (`code`), each address of a link (`link`, the raw address,
   * before it is checked) and each word of the text (`text`: a run without blanks, without the brackets, quotes and
   * signs of a sentence around it). A target whose `href` is no fragment (`#…`) is dropped: the reader never makes a
   * way out of the app on its own; only a target marked `external` may name an `https://` address. Text inside a link
   * is not asked.
   */
  refs?: (raw: string, where: RefWhere) => RefTarget | null;
}

// The checks that need no parser live in `markdown-links.ts` (the root of the kit offers them from there); this module
// keeps offering them for the apps that import them from `appkit-ui/markdown`.
import { hostOf, MAX_SOURCE, safeAssetPath, safeHref, safeRecordingPlace } from './markdown-links';
export { ASSET_IMAGE_TYPES, hostOf, MAX_SOURCE, safeAssetPath, safeHref, safeRecordingPlace } from './markdown-links';

export type Block =
  | { t: 'p'; children: Inline[] }
  | { t: 'h'; level: number; children: Inline[] }
  | { t: 'list'; ordered: boolean; start: number; items: Block[][] }
  | { t: 'quote'; children: Block[] }
  | { t: 'pre'; text: string; lang: string }
  | { t: 'hr' }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] };

/** Deeper than this is drawn flat: a body that nests a thousand quotes. */
const MAX_DEPTH = 12;

const md = new MarkdownIt({ html: false, linkify: false, typographer: false, breaks: false });

/**
 * The app's way to the images of a text read with `assets`. `url` gives the address to draw for a path below
 * `assets/`: a `blob:` URL the app made from the file (it fetched it itself, through its own checked route),
 * `undefined` while it still loads (the description shows), `null` when there is no such file. `missing` is the
 * app's word for that ("Image missing"): the kit has no words. With `open` the image is a button that shows it
 * larger.
 */
export interface ImageSource {
  url(src: string): string | null | undefined;
  missing: string;
  open?(src: string, url: string, alt: string): void;
  /**
   * Whether the picture at this address is drawn only as a background (`Picture.svelte`): an SVG, or bytes of no raster
   * kind the app knows. An `<img>` the browser offers to open on its own, and an SVG opened there runs its scripts in
   * the origin of the app. Without it every picture is an `<img>`.
   */
  background?(url: string): boolean;
}

// Kept here for the apps that import it from this module; the function lives in `image-url.ts`, which does not load
// markdown-it.
export { drawableImageUrl } from './image-url';

interface Tok {
  type: string;
  tag: string;
  content: string;
  info: string;
  children: Tok[] | null;
  attrs: [string, string][] | null;
  nesting: number;
}

/** What the reader carries down: the options and whether it is inside a link (no reference in a link). */
interface Ctx {
  assets: boolean;
  recordings: boolean;
  refs: ParseOptions['refs'];
  inLink: boolean;
}

/** The longest route a reference may have, and what makes a fragment: `#`, then no blank and no control sign. */
const MAX_REF_HREF = 2048;
const FRAGMENT = /^#[^\s\u0000-\u001f\u007f]*$/;

/** The route of a reference when it is one the reader takes: a fragment of this page, else `null`. */
export function safeRefHref(href: unknown): string | null {
  return typeof href === 'string' && href.length <= MAX_REF_HREF && FRAGMENT.test(href) ? href : null;
}

/** A link address as a person reads it (percent escapes decoded); the address itself when it cannot be decoded. */
function linkText(href: string): string {
  try {
    return md.normalizeLinkText(href);
  } catch {
    return href;
  }
}

/**
 * The address of an external reference when the reader takes it: absolute `https://` with a host, no user or
 * password, at most 2048 signs, no blank or control sign; else `null`. Returned as written (the app built it).
 */
export function safeExternalRefHref(href: unknown): string | null {
  if (typeof href !== 'string' || href.length > MAX_REF_HREF || !/^https:\/\/[^\s\u0000-\u001f\u007f]+$/.test(href)) {
    return null;
  }
  try {
    const url = new URL(href);
    return url.hostname !== '' && url.username === '' && url.password === '' ? href : null;
  } catch {
    return null;
  }
}

/** The app's target for `raw`, checked: `null` when there is none or its route is no fragment (no https address). */
function refOf(ctx: Ctx, raw: string, where: RefWhere): RefInline | null {
  if (!ctx.refs || ctx.inLink || raw === '') return null;
  const target = ctx.refs(raw, where);
  if (!target || typeof target.kind !== 'string') return null;
  if (target.external === true) {
    const href = safeExternalRefHref(target.href);
    return href === null ? null : { t: 'ref', kind: target.kind, href, external: true, children: [] };
  }
  const href = safeRefHref(target.href);
  return href === null ? null : { t: 'ref', kind: target.kind, href, children: [] };
}

/** Read Markdown into blocks. Text over the limit is one preformatted block (unless `unlimited`). */
export function parseMarkdown(source: string, options: ParseOptions = {}): Block[] {
  if (source.length > MAX_SOURCE && options.unlimited !== true) return [{ t: 'pre', text: source, lang: '' }];
  const tokens = md.parse(source, {}) as unknown as Tok[];
  const cursor = { i: 0 };
  const ctx: Ctx = { assets: options.assets === true, recordings: options.recordings === true, refs: options.refs, inLink: false };
  return readBlocks(tokens, cursor, 0, null, ctx);
}

function readBlocks(tokens: Tok[], c: { i: number }, depth: number, close: string | null, ctx: Ctx): Block[] {
  const out: Block[] = [];
  while (c.i < tokens.length) {
    const tok = tokens[c.i];
    if (!tok) break;
    if (close !== null && tok.type === close) {
      c.i += 1;
      return out;
    }
    c.i += 1;
    switch (tok.type) {
      case 'paragraph_open': {
        const inline = tokens[c.i];
        out.push({ t: 'p', children: inlineOf(inline, ctx) });
        c.i += 2; // inline, paragraph_close
        break;
      }
      case 'heading_open': {
        const inline = tokens[c.i];
        const level = Math.min(6, Math.max(1, Number(tok.tag.slice(1)) || 1));
        out.push({ t: 'h', level, children: inlineOf(inline, ctx) });
        c.i += 2;
        break;
      }
      case 'bullet_list_open':
      case 'ordered_list_open': {
        const ordered = tok.type === 'ordered_list_open';
        const start = Number(tok.attrs?.find(([k]) => k === 'start')?.[1] ?? 1) || 1;
        const items: Block[][] = [];
        const closeList = ordered ? 'ordered_list_close' : 'bullet_list_close';
        while (c.i < tokens.length && tokens[c.i]?.type !== closeList) {
          if (tokens[c.i]?.type === 'list_item_open') {
            c.i += 1;
            items.push(deeper(tokens, c, depth, 'list_item_close', ctx));
          } else {
            c.i += 1;
          }
        }
        c.i += 1;
        out.push({ t: 'list', ordered, start, items });
        break;
      }
      case 'blockquote_open':
        out.push({ t: 'quote', children: deeper(tokens, c, depth, 'blockquote_close', ctx) });
        break;
      case 'fence':
      case 'code_block':
        out.push({ t: 'pre', text: tok.content, lang: tok.info.trim().split(/\s+/)[0] ?? '' });
        break;
      case 'hr':
        out.push({ t: 'hr' });
        break;
      case 'table_open':
        out.push(readTable(tokens, c, ctx));
        break;
      default:
        // A token this reader does not know draws nothing.
        break;
    }
  }
  return out;
}

/** The children of a container; past the depth limit they are skipped whole. */
function deeper(tokens: Tok[], c: { i: number }, depth: number, close: string, ctx: Ctx): Block[] {
  if (depth >= MAX_DEPTH) {
    // Skip to the matching close without drawing: every token says whether
    // it opens (1), closes (-1) or stands alone (0).
    let level = 1;
    while (c.i < tokens.length && level > 0) {
      level += tokens[c.i]?.nesting ?? 0;
      c.i += 1;
    }
    return [];
  }
  return readBlocks(tokens, c, depth + 1, close, ctx);
}

function readTable(tokens: Tok[], c: { i: number }, ctx: Ctx): Block {
  const head: Inline[][] = [];
  const rows: Inline[][][] = [];
  let row: Inline[][] | null = null;
  let inHead = false;
  while (c.i < tokens.length) {
    const tok = tokens[c.i];
    c.i += 1;
    if (!tok) break;
    if (tok.type === 'table_close') break;
    if (tok.type === 'thead_open') inHead = true;
    else if (tok.type === 'thead_close') inHead = false;
    else if (tok.type === 'tr_open') row = [];
    else if (tok.type === 'tr_close') {
      if (row) {
        if (inHead) head.push(...row);
        else rows.push(row);
      }
      row = null;
    } else if (tok.type === 'th_open' || tok.type === 'td_open') {
      row?.push(inlineOf(tokens[c.i], ctx));
      c.i += 2; // inline, close
    }
  }
  return { t: 'table', head, rows };
}

function inlineOf(token: Tok | undefined, ctx: Ctx): Inline[] {
  if (!token || token.type !== 'inline') return [];
  return readInline(token.children ?? [], { i: 0 }, null, ctx);
}

/** The signs around a word that belong to the sentence, not to the reference: `(ABC-12),` is the word `ABC-12`. */
const LEAD = /^[([{<"'„“‚‘«»]+/;
const TRAIL = /[)\]}>"'“”‘’«».,;:!?]+$/;

/**
 * A text with the references of the app in it: each word (a run without blanks) is asked without the signs of the
 * sentence around it; a hit becomes a `ref` with that word, the rest stays text. Only whole words: `ALL/x` in
 * `ALL/xy` is none.
 */
function textWithRefs(text: string, ctx: Ctx): Inline[] {
  return withRefs(text, ctx, 'text');
}

/** What parts a text into words: blanks, and the `,` `;` `=` of a list or an option (`--commits=a@1,b@2`). */
const SEPARATOR = /([\s,;=]+)/;

/**
 * A text or a code span with the references in it, word by word (`SEPARATOR`). A code span the app knows as a whole is
 * one reference; else each known word of it is, and the rest stays code (`tasks done ALL/x` → code, ref, nothing lost).
 */
function withRefs(text: string, ctx: Ctx, where: 'text' | 'code'): Inline[] {
  const piece = (s: string): Inline => (where === 'code' ? { t: 'code', text: s } : { t: 'text', text: s });
  if (!ctx.refs || ctx.inLink) return [piece(text)];
  if (where === 'code') {
    const whole = refOf(ctx, text, 'code');
    if (whole !== null) return [{ ...whole, children: [piece(text)] }];
  }
  const out: Inline[] = [];
  let plain = '';
  for (const part of text.split(SEPARATOR)) {
    const lead = LEAD.exec(part)?.[0] ?? '';
    const rest = part.slice(lead.length);
    const trail = TRAIL.exec(rest)?.[0] ?? '';
    const word = rest.slice(0, rest.length - trail.length);
    const separator = part === '' || new RegExp(`^${SEPARATOR.source}$`).test(part);
    // a code span that is one word was asked as a whole above
    const asked = where === 'code' && word === text;
    const target = word === '' || separator || asked ? null : refOf(ctx, word, where);
    if (target === null) {
      plain += part;
      continue;
    }
    plain += lead;
    if (plain !== '') out.push(piece(plain));
    out.push({ ...target, children: [piece(word)] });
    plain = trail;
  }
  if (plain !== '') out.push(piece(plain));
  return out;
}

function readInline(tokens: Tok[], c: { i: number }, close: string | null, ctx: Ctx): Inline[] {
  const out: Inline[] = [];
  while (c.i < tokens.length) {
    const tok = tokens[c.i];
    if (!tok) break;
    c.i += 1;
    if (close !== null && tok.type === close) return out;
    switch (tok.type) {
      case 'text':
      case 'text_special':
        out.push(...textWithRefs(tok.content, ctx));
        break;
      case 'softbreak':
        out.push({ t: 'text', text: ' ' });
        break;
      case 'hardbreak':
        out.push({ t: 'br' });
        break;
      case 'code_inline':
        // a code span keeps its look and only becomes clickable, as a whole or word by word
        out.push(...withRefs(tok.content, ctx, 'code'));
        break;
      case 'em_open':
        out.push({ t: 'em', children: readInline(tokens, c, 'em_close', ctx) });
        break;
      case 'strong_open':
        out.push({ t: 'strong', children: readInline(tokens, c, 'strong_close', ctx) });
        break;
      case 's_open':
        out.push({ t: 'del', children: readInline(tokens, c, 's_close', ctx) });
        break;
      case 'link_open': {
        const href = tok.attrs?.find(([k]) => k === 'href')?.[1] ?? '';
        // the address is asked first, as a person reads it: markdown-it keeps it percent-encoded (`%C3%9C`, `%20`),
        // the app's table names the file as it is (`Ü`, a blank); a relative link to another document is its reference
        const target = refOf(ctx, linkText(href), 'link');
        const children = readInline(tokens, c, 'link_close', { ...ctx, inLink: true });
        if (target !== null) {
          out.push({ ...target, children });
          break;
        }
        const place = ctx.recordings && !ctx.inLink ? safeRecordingPlace(href) : null;
        if (place !== null) {
          out.push({ t: 'recording', ...place, children });
          break;
        }
        const safe = safeHref(href);
        out.push({ t: 'link', href: safe, host: safe === null ? null : hostOf(safe), children });
        break;
      }
      case 'image': {
        // Without `assets` no image is fetched: it is its description, as text. With it, only a file below
        // `assets/` keeps its path; the page asks the app for it and never fetches the address itself.
        const src = ctx.assets ? safeAssetPath(tok.attrs?.find(([k]) => k === 'src')?.[1] ?? '') : null;
        out.push(src === null ? { t: 'image', alt: tok.content } : { t: 'image', alt: tok.content, src });
        break;
      }
      default:
        break;
    }
  }
  return out;
}
