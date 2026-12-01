// What a page does with a file, by its name, and the rows of a CSV or TSV text. Nothing here reads a file: the app
// reads it (through its hub or a folder handle) and hands the text or a URL to `FileView.svelte`.

/** How much of a text file a page shows: the first bytes, with a note that there is more. */
export const MAX_PREVIEW_TEXT = 512 * 1024;
/** The biggest picture a page decodes. */
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

/**
 * The kinds of file: `image` (always through an `<img>`, an SVG too, so it runs no script), `markdown` (the reader),
 * `table` (CSV or TSV as a table), `text` (coloured by `highlight` when its language is known), `pdf` and `html`
 * (only opened in a new tab, never inside the page), `office` and `archive` (only by the system's app), `other`.
 */
export type FileKindName = 'image' | 'markdown' | 'table' | 'text' | 'pdf' | 'html' | 'office' | 'archive' | 'other';

export type FileKind = {
  kind: FileKindName;
  /** The extension in small letters, without the dot; empty when there is none. */
  ext: string;
  /** The type a picture, a PDF or an HTML file is served with; null for the other kinds. */
  mime: string | null;
  /** The language of the text (`languageForPath`); `plaintext` for a kind that is not text. */
  lang: string;
};

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
};
const OFFICE_TYPES = new Set([
  'doc',
  'docx',
  'dot',
  'dotx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'odt',
  'ods',
  'odp',
  'rtf',
  'msg',
  'eml',
]);
const ARCHIVE_TYPES = new Set(['zip', 'gz', '7z', 'tar', 'tgz', 'rar', 'cab']);
/** Text without a language of its own. */
const PLAIN_TEXT = new Set(['txt', 'text', 'out', 'conf', 'cfg', 'env', 'properties', 'gitignore', 'editorconfig']);

const EXT_LANG: Readonly<Record<string, string>> = {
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
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  svelte: 'svelte',
  py: 'python',
  go: 'go',
  rs: 'rust',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  java: 'java',
  rb: 'ruby',
  php: 'php',
  css: 'css',
  scss: 'scss',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  sql: 'sql',
  ps1: 'powershell',
  bat: 'bat',
  cmd: 'bat',
  vim: 'vim',
  diff: 'diff',
  patch: 'diff',
  md: 'markdown',
  markdown: 'markdown',
};

const NAME_LANG: Readonly<Record<string, string>> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
};

/** Files without an extension that are text. */
const TEXT_NAMES = new Set(['readme', 'license', 'licence', 'changelog', 'authors', 'notice', 'copying']);

/** The last part of a path (`/` or `\` between the parts), in small letters. */
function baseName(path: string): string {
  return (path.split(/[/\\]/).pop() ?? path).toLowerCase();
}

/** The extension of a path in small letters, without the dot; empty for none and for a name like `.gitignore`. */
function extension(path: string): string {
  const base = baseName(path);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? (base.startsWith('.') ? base.slice(1) : '') : base.slice(dot + 1);
}

/**
 * The language of a file for `highlight`, from its name: by extension, or a known name without one (`Makefile`).
 * `plaintext` when there is none; `highlight` colours only some of these names (`canHighlight`).
 */
export function languageForPath(path: string): string {
  const base = baseName(path);
  if (Object.hasOwn(NAME_LANG, base)) return NAME_LANG[base] as string;
  const ext = extension(path);
  return Object.hasOwn(EXT_LANG, ext) ? (EXT_LANG[ext] as string) : 'plaintext';
}

/** What a page does with a file, by its name (see `FileKindName`). */
export function fileKind(path: string): FileKind {
  const ext = extension(path);
  const lang = languageForPath(path);
  if (Object.hasOwn(IMAGE_TYPES, ext)) return { kind: 'image', ext, mime: IMAGE_TYPES[ext] as string, lang: 'plaintext' };
  if (ext === 'pdf') return { kind: 'pdf', ext, mime: 'application/pdf', lang: 'plaintext' };
  if (ext === 'html' || ext === 'htm') return { kind: 'html', ext, mime: 'text/html', lang };
  if (ext === 'md' || ext === 'markdown') return { kind: 'markdown', ext, mime: null, lang };
  if (ext === 'csv' || ext === 'tsv') return { kind: 'table', ext, mime: null, lang };
  if (OFFICE_TYPES.has(ext)) return { kind: 'office', ext, mime: null, lang: 'plaintext' };
  if (ARCHIVE_TYPES.has(ext)) return { kind: 'archive', ext, mime: null, lang: 'plaintext' };
  if (lang !== 'plaintext' || PLAIN_TEXT.has(ext) || (ext === '' && TEXT_NAMES.has(baseName(path)))) {
    return { kind: 'text', ext, mime: null, lang };
  }
  return { kind: 'other', ext, mime: null, lang: 'plaintext' };
}

/** At most this many rows are read into a table; the rest is left out (`truncated`). */
export const MAX_TABLE_ROWS = 5000;

/**
 * The rows of a CSV (`,`) or TSV (`\t`) text: a field in `"` may hold the separator, a line break and `""` (a quote).
 * A final line break adds no row. At most `maxRows` rows and `maxCells` cells (`truncated` says that there were
 * more), at most `maxColumns` fields of a row (`columnsTruncated` says that a row had more).
 */
export function parseDelimited(
  text: string,
  sep: ',' | '\t',
  maxRows = MAX_TABLE_ROWS,
  maxColumns = MAX_TABLE_COLUMNS,
  maxCells = MAX_TABLE_CELLS,
): { rows: string[][]; truncated: boolean; columnsTruncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let i = 0;
  let quoted = false;
  let cells = 0;
  let columnsTruncated = false;
  const endField = (): void => {
    if (row.length < maxColumns) row.push(field);
    else columnsTruncated = true;
    field = '';
  };
  const endRow = (): boolean => {
    endField();
    rows.push(row);
    cells += row.length;
    row = [];
    return rows.length >= maxRows || cells >= maxCells;
  };
  while (i < text.length) {
    const c = text[i] as string;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      field += c;
      i += 1;
      continue;
    }
    if (c === '"' && field === '') {
      quoted = true;
      i += 1;
    } else if (c === sep) {
      endField();
      i += 1;
    } else if (c === '\n' || c === '\r') {
      i += c === '\r' && text[i + 1] === '\n' ? 2 : 1;
      if (endRow()) return { rows, truncated: i < text.length, columnsTruncated };
    } else {
      field += c;
      i += 1;
    }
  }
  if (field !== '' || row.length > 0 || quoted) endRow();
  return { rows, truncated: false, columnsTruncated };
}

/** At most this many columns are read into a table; the fields after them are left out (`columnsTruncated`). */
export const MAX_TABLE_COLUMNS = 100;
/** At most this many cells: the rows after them are left out (`truncated`), so a wide table stays drawable. */
export const MAX_TABLE_CELLS = 100_000;

const NUMBER_CELL = /^\s*[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)(?:[eE][+-]?\d+)?\s*(?:%\s*)?$/;

/** Whether a cell of a table holds one number (a decimal point or comma, an exponent, a `%`), spaces around it. */
export function isNumberCell(cell: string): boolean {
  return NUMBER_CELL.test(cell);
}

/**
 * The URL a page may use for a file of this kind, or undefined: http(s) and blob: (and a path on the page's own
 * origin, never one that starts with two slashes) for every kind, a `data:image/...` only for a picture. Never
 * `javascript:` or another scheme.
 */
export function safeFileUrl(url: string, kind: FileKindName): string | undefined {
  // `//host/x` (or `/\host`, which a URL parser reads the same) is another host, and on a `file:` page a share of the
  // network whose sign-in Windows would offer; only a path of the page itself is taken without a scheme.
  if (/^\s*[/\\]{2}/.test(url)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url, 'https://page.invalid/');
  } catch {
    return undefined;
  }
  if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'blob:') return url;
  if (kind === 'image' && parsed.protocol === 'data:' && /^data:image\/[a-z0-9.+-]+[;,]/i.test(url)) return url;
  return undefined;
}

/** The words of `FileView` (and of the `CsvTable` in it). */
export interface FileViewLabels {
  /** While the app reads the text. */
  loading: string;
  /** The note that only the first part is shown; `{size}` is the limit (`512 kB`). */
  truncated: string;
  /** The link into a new tab; `{name}` is the name of the file. */
  openTab: string;
  openTabHint: string;
  reveal: string;
  revealHint: string;
  /** A kind the page cannot show. */
  noPreview: string;
  /** The switch of a table to its raw text, and back. */
  raw: string;
  table: string;
  tableHint: string;
  /** The note when rows of a table were left out; `{n}` is the number shown. */
  moreRows: string;
  /** The note when columns of a table were left out; `{n}` is the number shown. */
  moreColumns: string;
}

/** The labels of `FileView` from a dictionary that holds the `kit.file.*` keys of `kitTexts`. */
export function fileViewLabels(t: (key: string) => string): FileViewLabels {
  return {
    loading: t('kit.file.loading'),
    truncated: t('kit.file.truncated'),
    openTab: t('kit.file.open_tab'),
    openTabHint: t('kit.file.hint.open_tab'),
    reveal: t('kit.file.reveal'),
    revealHint: t('kit.file.hint.reveal'),
    noPreview: t('kit.file.no_preview'),
    raw: t('kit.file.raw'),
    table: t('kit.file.table'),
    tableHint: t('kit.file.hint.table'),
    moreRows: t('kit.file.more_rows'),
    moreColumns: t('kit.file.more_columns'),
  };
}
