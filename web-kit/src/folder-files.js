// The files of a folder in a web variant: read from the folder the person picked (File System Access API) into plain
// bytes, put into the in-memory file system of the engine's VM (lua-vm.js), and compared with that state later to find
// what the engine changed (the list write-back.js walks).
//
// The folder is the person's, but its names and sizes are untrusted input: a name with a separator, a NUL or a dot
// segment never becomes a path, a file over the cap is skipped and reported, and a folder over the budget is refused as
// a whole: a folder read only in part would show wrong data without a word.
//
// Which files count is the app's: its selection (`{ dir, file, stub }`) is asked with paths relative to the folder, by
// the reader, by the look at the folder and by the write-back, so that nothing is written where nothing is read.

import { isDir, isFile, mkdirTree, removeTree } from './lua-vm.js';

export const DEFAULT_LIMITS = Object.freeze({
  maxFiles: 20_000,
  maxFileBytes: 4 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
  maxDepth: 32,
});

/** The folder is over a budget (files, total bytes, depth): nothing is returned, because a part would mislead. */
export class FolderLimitError extends Error {
  constructor(limit, message) {
    super(message);
    this.name = 'FolderLimitError';
    this.limit = limit;
  }
}

/**
 * Files as the record a worker message carries (relative path -> bytes). The paths come from the folder, so a key can
 * be `__proto__`: on a plain `{}` that assignment sets the prototype and the file is lost. Without a prototype the key
 * is an ordinary own property, and it survives the structured clone of `postMessage` as one.
 */
export function filesRecord(entries) {
  const record = Object.create(null);
  for (const [path, bytes] of entries) record[path] = bytes;
  return record;
}

/**
 * A name that may become one segment of a path inside the VM. A name that is no well-formed text (half a surrogate
 * pair) would come back from the VM as another one, and a file named `__proto__` would not come back at all (Emscripten
 * keeps the entries of a folder in a plain object): it would read as removed, and the write-back would remove it.
 */
export function safeName(name) {
  return (
    typeof name === 'string' &&
    name !== '' &&
    name !== '.' &&
    name !== '..' &&
    name !== '__proto__' &&
    name.length <= 255 &&
    !/[/\\\0]/.test(name) &&
    name.isWellFormed()
  );
}

// What Windows takes for a device whatever the extension ("nul.md", "COM1.txt", "con .md"), also with the superscript
// digits it reads as digits.
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9\u00b9\u00b2\u00b3])[ ]*(?:\.|$)/i;

/**
 * A name a new file or folder may get: one every system the folder may be synced to can hold. On Windows a device name
 * is no file, a dot or a blank at the end is dropped (the file would have another name than the page thinks), and ":"
 * names a stream of another file.
 */
export function portableName(name) {
  // eslint-disable-next-line no-control-regex
  return safeName(name) && !/[\u0000-\u001f\u007f<>:"|?*]/.test(name) && !/[. ]$/.test(name) && !DEVICE.test(name);
}

/** For a selection's `dir`: neither a hidden folder (`.git`, `.obsidian`, ...) nor `node_modules`. */
export function plainDir(path) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return !name.startsWith('.') && name !== 'node_modules';
}

/** A selection without its functions would read nothing or, worse, write anywhere: refused by name. */
export function checkSelection(select) {
  if (typeof select?.dir !== 'function' || typeof select?.file !== 'function') {
    throw new TypeError('the selection of the folder needs the functions dir(path) and file(path)');
  }
  return select;
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * Walk the files of `root` the selection takes, in the same order on every machine (an engine's documents must not
 * depend on the order a file system lists in). `each.name` gets a path whose name is not safe, `each.deep` a folder
 * nested too deep, `each.file` a file; `each.full()` ends the walk.
 */
async function walkFolder(root, select, maxDepth, each) {
  checkSelection(select);
  async function walk(dir, prefix, depth, all) {
    if (depth > maxDepth) return each.deep(prefix);
    const entries = [];
    for await (const entry of dir.values()) entries.push(entry);
    entries.sort(byName);
    for (const entry of entries) {
      if (each.full()) return;
      const path = prefix + entry.name;
      if (!safeName(entry.name)) {
        each.name(path);
      } else if (entry.kind === 'directory') {
        const enter = select.dir(path, entries);
        if (enter) await walk(entry, `${path}/`, depth + 1, all || enter === 'all');
      } else if (entry.kind === 'file' && (all || select.file(path))) {
        await each.file(entry, path);
      }
    }
  }
  await walk(root, '', 0, false);
}

/** The first bytes of a stub: a NUL, so no text file of a folder is ever taken for one. */
const STUB_HEAD = '\u0000appkit-web-stub/1\n';

/**
 * What the VM holds in place of the file at `path` when the selection wants a stub: a few bytes that name it. An engine
 * lists, moves and removes such a file by name; the write-back turns a stub that was moved or removed into a move or a
 * removal of the real file, and never writes a stub's bytes into the folder.
 */
export function stubOf(path) {
  return new TextEncoder().encode(`${STUB_HEAD}${path}\n`);
}

/** The path a stub stands for; null for any other bytes. */
export function stubPath(bytes) {
  const head = new TextEncoder().encode(STUB_HEAD);
  if (bytes.byteLength <= head.byteLength + 1 || bytes[bytes.byteLength - 1] !== 0x0a) return null;
  for (let i = 0; i < head.byteLength; i++) if (bytes[i] !== head[i]) return null;
  return new TextDecoder().decode(bytes.subarray(head.byteLength, bytes.byteLength - 1));
}

/** Read the folder `root` into memory. Throws `FolderLimitError` when it is over a budget. */
export async function readFolder(root, select, limits = {}) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  const out = { files: new Map(), stamps: new Map(), stubs: new Set(), skipped: [], totalBytes: 0 };

  function keep(path, bytes, stamp) {
    out.totalBytes += bytes.byteLength;
    if (out.totalBytes > lim.maxTotalBytes) {
      throw new FolderLimitError('maxTotalBytes', `the files to read are larger than ${lim.maxTotalBytes} bytes together`);
    }
    out.files.set(path, bytes);
    out.stamps.set(path, stamp);
  }

  await walkFolder(root, select, lim.maxDepth, {
    full: () => false,
    name: (path) => out.skipped.push({ path, reason: 'name' }),
    deep: (prefix) => {
      throw new FolderLimitError('maxDepth', `the folder is nested deeper than ${lim.maxDepth} levels (at ${prefix})`);
    },
    async file(handle, path) {
      if (out.files.size >= lim.maxFiles) {
        throw new FolderLimitError('maxFiles', `the folder holds more than ${lim.maxFiles} files to read`);
      }
      let file;
      let bytes = null;
      try {
        file = await handle.getFile();
        if (select.stub?.(path, file.size)) {
          // The stamp is the real file's (its size and time); the content is not read.
          out.stubs.add(path);
          bytes = stubOf(path);
        } else if (file.size <= lim.maxFileBytes) {
          bytes = new Uint8Array(await file.arrayBuffer());
        }
      } catch {
        out.stubs.delete(path);
        out.skipped.push({ path, reason: 'unreadable' });
        return;
      }
      const stub = out.stubs.has(path);
      // The size the handle announced is not the size that came: check what is in hand.
      if (bytes === null || (!stub && bytes.byteLength > lim.maxFileBytes)) {
        out.skipped.push({ path, reason: 'too-large' });
        return;
      }
      keep(path, bytes, { size: stub ? file.size : bytes.byteLength, lastModified: file.lastModified });
    },
  });
  return out;
}

/**
 * The bytes of the file at `path` (relative to `root`, `/` separated) as the folder holds it now: each part is looked
 * up by its exact name among the entries of its folder, a folder for every part but the last, a file for that one.
 * `missing` when a part is not there or not of its kind (or a name is not one a path may hold), `too_large` over
 * `maxBytes`; with `head` a larger file gives its first `maxBytes` instead (`truncated`, cut at the end of a character).
 */
export async function readFileAt(root, path, maxBytes, head = false) {
  const parts = path.split('/');
  if (!parts.every(safeName)) return 'missing';
  let dir = root;
  for (const [i, part] of parts.entries()) {
    let found;
    for await (const entry of dir.values()) {
      if (entry.name === part) {
        found = entry;
        break;
      }
    }
    if (!found) return 'missing';
    if (i < parts.length - 1) {
      if (found.kind !== 'directory') return 'missing';
      dir = found;
      continue;
    }
    if (found.kind !== 'file') return 'missing';
    const file = await found.getFile();
    if (file.size > maxBytes) {
      if (!head) return 'too_large';
      const start = file.slice ? await file.slice(0, maxBytes).arrayBuffer() : (await file.arrayBuffer()).slice(0, maxBytes);
      return { bytes: cutAtCharacter(new Uint8Array(start)), truncated: true };
    }
    return { bytes: new Uint8Array(await file.arrayBuffer()) };
  }
  return 'missing';
}

/**
 * The bytes without a character the end cut in two: when the bytes are UTF-8 up to an incomplete sequence at the end,
 * that sequence goes. A text that is no UTF-8 elsewhere stays as it is.
 */
export function cutAtCharacter(bytes) {
  const strict = new TextDecoder('utf-8', { fatal: true });
  const valid = (part) => {
    try {
      strict.decode(part);
      return true;
    } catch {
      return false;
    }
  };
  if (valid(bytes)) return bytes;
  // Walk back over at most three continuation bytes to the start of the last sequence.
  let start = bytes.length - 1;
  while (start >= 0 && bytes.length - start <= 4 && (bytes[start] & 0xc0) === 0x80) start -= 1;
  if (start < 0 || !valid(bytes.subarray(0, start))) return bytes;
  const lead = bytes[start];
  const need = lead >= 0xf0 && lead <= 0xf4 ? 4 : lead >= 0xe0 && lead < 0xf0 ? 3 : lead >= 0xc2 && lead < 0xe0 ? 2 : 1;
  return need > 1 && bytes.length - start < need ? bytes.subarray(0, start) : bytes;
}

/** A 53-bit hash of a text (cyrb53): a signature to compare, not a secret. */
function hash53(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** One file as a stamp: its size and the time it was changed (empty when the handle does not tell). */
export function stampText(size, lastModified) {
  return `${size}\0${lastModified ?? ''}`;
}

/**
 * What the folder looks like from outside: every file `readFolder` would take -> its size and time, or `unreadable`. It
 * reads no content, so asking often is cheap. A folder over a budget is the reader's to refuse, here the look only ends.
 */
export async function folderStamps(root, select, limits = {}) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  const stamps = new Map();
  await walkFolder(root, select, lim.maxDepth, {
    full: () => stamps.size > lim.maxFiles,
    name: () => {},
    deep: () => {},
    async file(handle, path) {
      try {
        const file = await handle.getFile();
        stamps.set(path, stampText(file.size, file.lastModified));
      } catch {
        stamps.set(path, 'unreadable');
      }
    },
  });
  return stamps;
}

/** The signature of a set of stamps: the same files with the same sizes and times give the same short text. */
export function signatureOf(stamps) {
  const lines = Array.from(stamps, ([path, stamp]) => `${path}\0${stamp}`).sort();
  return `${lines.length}:${hash53(lines.join('\n'))}`;
}

function sameBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * A folder in the VM's file system and the state it was loaded in. `changes()` says what the engine did since: the
 * files to write back, create or delete in the folder on disk.
 */
export class FolderMount {
  #loaded = new Map();

  constructor(fs, root) {
    if (!root.startsWith('/') || !root.slice(1).split('/').every(safeName)) {
      throw new Error(`the root must be an absolute folder inside the VM, got ${JSON.stringify(root)}`);
    }
    this.fs = fs;
    this.root = root;
  }

  /** Replace whatever the root holds with `files` (relative path -> bytes) and remember it as the loaded state. */
  load(files) {
    // Asked before anything is touched: a path that leaves the root must not cost the folder that is loaded.
    const bad = [...files.keys()].find((rel) => !rel.split('/').every(safeName));
    if (bad !== undefined) throw new Error(`not a plain path inside the folder: ${JSON.stringify(bad)}`);
    if (this.#exists(this.root)) removeTree(this.fs, this.root);
    mkdirTree(this.fs, this.root);
    this.#loaded = new Map();
    for (const [rel, bytes] of files) {
      const abs = `${this.root}/${rel}`;
      mkdirTree(this.fs, abs.slice(0, abs.lastIndexOf('/')));
      this.fs.writeFile(abs, bytes);
      // A copy: the caller's array and the VM must never be the one place both sides compare against.
      this.#loaded.set(rel, bytes.slice());
    }
  }

  /** What the engine changed since the last `load` or `accept`. */
  changes() {
    const now = this.#current();
    const added = [];
    const modified = [];
    const removed = [];
    for (const [rel, bytes] of now) {
      const before = this.#loaded.get(rel);
      if (!before) added.push(rel);
      else if (!sameBytes(before, bytes)) modified.push(rel);
    }
    for (const rel of this.#loaded.keys()) if (!now.has(rel)) removed.push(rel);
    // A folder the loaded files lay in that is not in the VM any more. Folders the engine left alone stay, also empty.
    const dirs = new Set();
    for (const rel of this.#loaded.keys()) {
      for (let at = rel.lastIndexOf('/'); at > 0; at = rel.lastIndexOf('/', at - 1)) dirs.add(rel.slice(0, at));
    }
    const removedDirs = [...dirs].filter((dir) => !this.#isFolder(`${this.root}/${dir}`));
    return { added: added.sort(), modified: modified.sort(), removed: removed.sort(), removedDirs: removedDirs.sort() };
  }

  /** The current bytes of a file in the VM (to write it back), or undefined when there is none. */
  read(rel) {
    const abs = `${this.root}/${rel}`;
    try {
      return isFile(this.fs.stat(abs).mode) ? this.fs.readFile(abs) : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The current state is now the loaded one: call it after the changes are written to the folder on disk. With `only`,
   * just those files are taken over (the ones that were written) and any other change stays pending.
   */
  accept(only) {
    if (!only) {
      this.#loaded = this.#current();
      return;
    }
    for (const rel of [...only.added, ...only.modified]) {
      const bytes = this.read(rel);
      if (bytes) this.#loaded.set(rel, bytes.slice());
      else this.#loaded.delete(rel);
    }
    for (const rel of only.removed) this.#loaded.delete(rel);
  }

  #isFolder(path) {
    try {
      return isDir(this.fs.stat(path).mode);
    } catch {
      return false;
    }
  }

  #exists(path) {
    try {
      this.fs.stat(path);
      return true;
    } catch {
      return false;
    }
  }

  #current() {
    const out = new Map();
    const walk = (abs, rel) => {
      for (const name of this.fs.readdir(abs)) {
        if (name === '.' || name === '..') continue;
        const child = `${abs}/${name}`;
        if (isDir(this.fs.stat(child).mode)) walk(child, `${rel}${name}/`);
        else out.set(rel + name, this.fs.readFile(child).slice());
      }
    };
    if (this.#exists(this.root)) walk(this.root, '');
    return out;
  }
}
