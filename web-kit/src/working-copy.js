// The working copy of a phone page that keeps a folder or a repository itself: the files in the app's own storage (the
// Origin Private File System, handed in by the app), what changed since they were read, a pull that never overwrites a
// change made on the phone, and one commit of the changes through appkit-web/github.
//
// Layout in the root the app gives (`navigator.storage.getDirectory()` or a folder of it):
//   files/<path>     the files as the app reads and writes them
//   theirs/<path>    for a conflict: the version of the repository, beside the phone's own
//   base/<path>      the version read of a file the phone changed, kept when the copy first writes over or removes it
//                    (only those: the copy does not double in size). Trusted only when its blob id is the one in
//                    meta.json; without it `base()` fetches the blob from GitHub.
//   meta.json        what the copy is of, the commit it was read at, the blob id of every file at that commit, the
//                    conflicts; written last, through a writable that takes effect on close, so a pull or a load cut
//                    short leaves the copy as it was before, plus files that `status` names as changed
//
// What it keeps to:
//   - Only the paths `keep(path)` lets through come in, are written or are committed (the app's data classes): the
//     others are never fetched and never stored, not only hidden.
//   - A pull takes a file from the repository only where the phone did not change it; where both changed it, the file
//     is a conflict with both versions kept, and nothing is committed until the person chose for each.
//   - A commit is written on top of the commit the copy was read at, never forced (`head-moved`: pull first).
//   - A folder without Git (`source.kind === 'folder'`) has no repository: no pull, no commit, only the files, and
//     `exportTo` to write them back to a folder the person picks.
//   - What is read from GitHub is stored byte for byte: a text whose bytes are not the blob is fetched raw instead.

import { writablePath } from './github.js';

/** The version of `meta.json`. */
export const META_SCHEMA = 1;
/** The file of the copy's state in the root. */
export const META_FILE = 'meta.json';
/** The largest file taken from a picked folder (a vault keeps text; a video does not belong in the copy). */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** The most files a copy holds. */
export const MAX_FILES = 50_000;

/** What went wrong with the copy, in words the page can act on. */
export class WorkingCopyError extends Error {
  /** @param {'empty'|'full'|'conflicts'|'not-kept'|'no-repository'|'nothing'|'damaged'|'not-stored'} kind */
  constructor(kind, message) {
    super(message);
    this.name = 'WorkingCopyError';
    this.kind = kind;
  }
}

/** The Git blob id of bytes: sha1 of `blob <length>\0` and the bytes, as Git computes it. */
export async function gitBlobSha(bytes, subtle = globalThis.crypto.subtle) {
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head, 0);
  all.set(bytes, head.length);
  const digest = new Uint8Array(await subtle.digest('SHA-1', all));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Ask the browser to keep the app's storage when space runs short (`navigator.storage.persist()`). Returns `granted`,
 * `refused` or `unknown` (no StorageManager), for the page to say once what that means.
 */
export async function askToPersist(storage = globalThis.navigator?.storage) {
  if (!storage?.persist) return 'unknown';
  try {
    if (await storage.persisted?.()) return 'granted';
    return (await storage.persist()) ? 'granted' : 'refused';
  } catch {
    return 'unknown';
  }
}

/**
 * The bytes of the blobs of `files` (`{ sha }`), a map from blob id to bytes. GitHub gives text for a blob it takes for
 * text, also one that is not UTF-8: the bytes count only when they are the blob (same id), else the raw bytes are
 * fetched, so that reading a file never changes it.
 */
export async function blobContents(gh, repo, files, digest = gitBlobSha) {
  const blobs = await gh.blobs(repo, files.map((f) => f.sha));
  const out = new Map();
  for (const f of files) {
    if (out.has(f.sha)) continue;
    const blob = blobs.get(f.sha);
    const asText = blob && 'text' in blob ? new TextEncoder().encode(blob.text) : null;
    out.set(f.sha, asText && (await digest(asText)) === f.sha ? asText : await gh.blobBytes(repo, f.sha));
  }
  return out;
}

/**
 * The working copy in `root` (a `FileSystemDirectoryHandle` of the app's own storage). `keep(path)` is the app's rule
 * of what may be on the phone.
 */
export function workingCopy({ root, keep, digest = gitBlobSha }) {
  if (typeof keep !== 'function') throw new TypeError('a working copy needs the rule of what it may keep');
  const kept = (path) => writablePath(path) && keep(path) === true;
  let queue = Promise.resolve();
  /** One operation at a time: a pull and a write of the page must not interleave. */
  const serial = (fn) => {
    const run = queue.then(() => fn());
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  async function meta() {
    const text = await readText(root, META_FILE);
    if (text === null) return null;
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      throw new WorkingCopyError('damaged', 'the state of the copy cannot be read; disconnect and load it again');
    }
    if (value?.schema !== META_SCHEMA || !isObject(value.source) || !isObject(value.base)) {
      throw new WorkingCopyError('damaged', 'the state of the copy has an unknown form; disconnect and load it again');
    }
    value.base = dict(value.base);
    value.conflicts = dict(isObject(value.conflicts) ? value.conflicts : {});
    return value;
  }

  async function saveMeta(value) {
    await writeBytes(root, [META_FILE], new TextEncoder().encode(JSON.stringify({ ...value, schema: META_SCHEMA })));
  }

  async function requireMeta() {
    const m = await meta();
    if (!m) throw new WorkingCopyError('empty', 'nothing is loaded yet');
    return m;
  }

  async function requireRepo() {
    const m = await requireMeta();
    if (m.source.kind !== 'github') throw new WorkingCopyError('no-repository', 'a folder without a repository has no pull and no commit');
    return m;
  }

  /** The changes of the phone against the commit read: path to `added`, `modified` or `deleted`. */
  async function changes(m) {
    const out = [];
    const present = new Map();
    for await (const [path, bytes] of walkFiles(await sub(root, 'files', false), '')) {
      if (!kept(path)) continue;
      present.set(path, await digest(bytes));
    }
    for (const [path, sha] of present) {
      const base = m.base[path];
      if (base === undefined) out.push({ path, kind: 'added', sha });
      else if (base !== sha) out.push({ path, kind: 'modified', sha });
    }
    for (const path of Object.keys(m.base)) if (!present.has(path) && kept(path)) out.push({ path, kind: 'deleted', sha: null });
    return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  async function writeFile(dir, path, bytes) {
    await writeBytes(root, [dir, ...path.split('/')], bytes);
  }

  /** The stored bytes at `segments` when they are the blob `sha`, else `null`. */
  async function storedBlob(segments, sha) {
    let bytes;
    try {
      bytes = await readBytes(root, segments);
    } catch (err) {
      if (err?.name === 'TypeMismatchError') return null; // a folder was a file since, or the other way round
      throw err;
    }
    return bytes !== null && (await digest(bytes)) === sha ? bytes : null;
  }

  /** Keep the version read. Best effort: without it `base()` fetches it again. */
  async function storeBase(path, bytes) {
    try {
      await writeBytes(root, ['base', ...path.split('/')], bytes);
    } catch {
      // A full storage or a name that is a folder by now: the change of the person is what counts.
    }
  }

  async function dropBase(path) {
    try {
      await removePath(root, ['base', ...path.split('/')]);
    } catch {
      // A leftover is never taken for another version: its blob id is checked.
    }
  }

  /** Before the file changes for the first time: keep the version read. */
  async function keepBase(m, path) {
    const sha = m.source.kind === 'github' ? m.base[path] : undefined;
    if (sha === undefined) return;
    const now = await storedBlob(['files', ...path.split('/')], sha);
    if (now !== null) await storeBase(path, now);
  }

  return {
    /** What the copy is of and how it stands, or `null` before anything is loaded. */
    info: () =>
      serial(async () => {
        const m = await meta();
        if (!m) return null;
        return {
          source: m.source,
          head: m.head ?? null,
          readAt: m.readAt ?? null,
          files: Object.keys(m.base).length,
          conflicts: Object.keys(m.conflicts).sort(),
        };
      }),

    /** Load a repository's branch: only the kept paths are fetched. Replaces what was there. */
    loadFromGitHub: (gh, repo, branch, now = Date.now()) =>
      serial(async () => {
        const head = await gh.head(repo, branch);
        const files = await gh.tree(repo, head.tree, kept);
        if (files.length > MAX_FILES) throw new WorkingCopyError('full', `more than ${MAX_FILES} files`);
        const contents = await blobContents(gh, repo, files, digest);
        await clearAll(root);
        try {
          for (const f of files) await writeFile('files', f.path, contents.get(f.sha));
        } catch (err) {
          throw storageError(err);
        }
        const base = dict(Object.fromEntries(files.map((f) => [f.path, f.sha])));
        await saveMeta({ source: { kind: 'github', repo, branch }, head: head.commit, readAt: now, base, conflicts: dict() });
        return { files: files.length };
      }),

    /**
     * Load a folder the person picked (a handle of the picker or of `folderOfFiles`): only kept paths, no hidden
     * folders (`.git` among them), no file over `MAX_FILE_BYTES`. Replaces what was there. Returns what was left out.
     */
    loadFromFolder: (folder, now = Date.now()) =>
      serial(async () => {
        const taken = [];
        const skipped = { notKept: 0, tooBig: 0 };
        for await (const [path, file] of walkHandles(folder, '')) {
          if (!kept(path)) {
            skipped.notKept += 1;
            continue;
          }
          const f = await file.getFile();
          if (f.size > MAX_FILE_BYTES) {
            skipped.tooBig += 1;
            continue;
          }
          taken.push([path, new Uint8Array(await f.arrayBuffer())]);
          if (taken.length > MAX_FILES) throw new WorkingCopyError('full', `more than ${MAX_FILES} files`);
        }
        await clearAll(root);
        const base = dict();
        try {
          for (const [path, bytes] of taken) {
            await writeFile('files', path, bytes);
            base[path] = await digest(bytes);
          }
        } catch (err) {
          throw storageError(err);
        }
        await saveMeta({ source: { kind: 'folder', name: String(folder.name ?? '') }, head: null, readAt: now, base, conflicts: dict() });
        return { files: taken.length, skipped };
      }),

    /** The bytes of a file of the copy, or `null`. */
    read: (path) =>
      serial(async () => {
        if (!kept(path)) throw new WorkingCopyError('not-kept', 'this path is not on the phone');
        return readBytes(root, ['files', ...path.split('/')]);
      }),

    /** Write a file of the copy (text or bytes). */
    write: (path, content) =>
      serial(async () => {
        if (!kept(path)) throw new WorkingCopyError('not-kept', 'this path may not be written on the phone');
        const m = await requireMeta();
        const bytes = content instanceof Uint8Array ? content : new TextEncoder().encode(String(content));
        await keepBase(m, path);
        try {
          await writeFile('files', path, bytes);
        } catch (err) {
          throw storageError(err);
        }
      }),

    /** Remove a file of the copy. */
    remove: (path) =>
      serial(async () => {
        if (!kept(path)) throw new WorkingCopyError('not-kept', 'this path may not be written on the phone');
        await keepBase(await requireMeta(), path);
        await removePath(root, ['files', ...path.split('/')]);
      }),

    /**
     * The version of a file as it was read from the repository (the commit the copy stands on), for a comparison:
     * what the copy kept, else fetched with `gh` and then kept. `null`: the repository has no such file. Without a kept
     * version and without `gh` it is `not-stored`.
     */
    base: (path, gh = null) =>
      serial(async () => {
        if (!kept(path)) throw new WorkingCopyError('not-kept', 'this path is not on the phone');
        const m = await requireRepo();
        const sha = m.base[path];
        if (sha === undefined) return null;
        const segments = path.split('/');
        // Kept at the first change; the repository's side of a conflict; or the file itself, not changed.
        for (const dir of ['base', 'theirs', 'files']) {
          const bytes = await storedBlob([dir, ...segments], sha);
          if (bytes !== null) return bytes;
        }
        if (!gh) throw new WorkingCopyError('not-stored', 'the version read is not on this phone');
        const bytes = await gh.blobBytes(m.source.repo, sha);
        if ((await digest(bytes)) !== sha) throw new WorkingCopyError('damaged', 'GitHub sent other bytes than the version read');
        await storeBase(path, bytes);
        return bytes;
      }),

    /** Every path of the copy, sorted. */
    list: () =>
      serial(async () => {
        await requireMeta();
        const out = [];
        for await (const [path] of walkFiles(await sub(root, 'files', false), '')) if (kept(path)) out.push(path);
        return out.sort();
      }),

    /** What the phone changed since the commit it read (`[]` for a folder without a repository: nothing to compare). */
    status: () =>
      serial(async () => {
        const m = await requireMeta();
        if (m.source.kind !== 'github') return [];
        return changes(m);
      }),

    /**
     * Take what changed in the repository since the copy was read. A file the phone did not change is taken; one both
     * changed (to different contents) becomes a conflict: the phone's version stays in `files/`, the repository's goes
     * to `theirs/`. Returns `{ head, taken, conflicts }`.
     */
    pull: (gh, now = Date.now()) =>
      serial(async () => {
        const m = await requireRepo();
        const { repo, branch } = m.source;
        const head = await gh.head(repo, branch);
        if (head.commit === m.head) return { head: head.commit, taken: [], conflicts: Object.keys(m.conflicts).sort() };
        // The remote state of every kept path that may have changed: from compare when GitHub lists it whole, else the tree.
        const remote = new Map();
        const listed = await gh.changed(repo, m.head, head.commit);
        if (listed) {
          for (const c of listed) {
            if (c.previous && kept(c.previous)) remote.set(c.previous, null);
            if (!kept(c.path)) continue;
            remote.set(c.path, c.status === 'removed' ? null : c.sha);
          }
        } else {
          const files = await gh.tree(repo, head.tree, kept);
          const inTree = new Map(files.map((f) => [f.path, f.sha]));
          for (const [path, sha] of inTree) if (m.base[path] !== sha) remote.set(path, sha);
          for (const path of Object.keys(m.base)) if (!inTree.has(path)) remote.set(path, null);
        }
        const local = new Map((await changes(m)).map((c) => [c.path, c.sha]));
        const toFetch = [];
        for (const [path, sha] of remote) if (sha) toFetch.push({ path, sha });
        const contents = await blobContents(gh, repo, toFetch, digest);
        const base = dict(m.base);
        const conflicts = dict(m.conflicts);
        const taken = [];
        try {
          for (const [path, theirs] of remote) {
            await dropBase(path);
            const changedHere = local.has(path);
            const mine = changedHere ? local.get(path) : (base[path] ?? null);
            if (!changedHere || mine === theirs) {
              if (theirs === null) await removePath(root, ['files', ...path.split('/')]);
              else if (!changedHere) await writeFile('files', path, contents.get(theirs));
              if (theirs === null) delete base[path];
              else base[path] = theirs;
              if (path in conflicts) await removePath(root, ['theirs', ...path.split('/')]);
              delete conflicts[path];
              taken.push(path);
              continue;
            }
            // Both changed it: keep both. The phone's stays where it is; the repository's goes beside it.
            if (theirs === null) await removePath(root, ['theirs', ...path.split('/')]);
            else await writeFile('theirs', path, contents.get(theirs));
            conflicts[path] = { theirs };
            if (theirs === null) delete base[path];
            else base[path] = theirs;
          }
        } catch (err) {
          throw storageError(err);
        }
        await saveMeta({ ...m, head: head.commit, readAt: now, base, conflicts });
        return { head: head.commit, taken: taken.sort(), conflicts: Object.keys(conflicts).sort() };
      }),

    /** The repository's version of a conflict (`null`: the repository deleted the file). */
    theirs: (path) =>
      serial(async () => {
        const m = await requireRepo();
        if (!m.conflicts[path]) throw new WorkingCopyError('nothing', 'this file is no conflict');
        return m.conflicts[path].theirs === null ? null : readBytes(root, ['theirs', ...path.split('/')]);
      }),

    /** Settle a conflict: keep the phone's version (`mine`) or take the repository's (`theirs`). */
    resolve: (path, choice) =>
      serial(async () => {
        const m = await requireRepo();
        const conflict = m.conflicts[path];
        if (!conflict) throw new WorkingCopyError('nothing', 'this file is no conflict');
        if (choice === 'theirs') {
          if (conflict.theirs === null) await removePath(root, ['files', ...path.split('/')]);
          else {
            const bytes = await readBytes(root, ['theirs', ...path.split('/')]);
            if (bytes === null) throw new WorkingCopyError('damaged', 'the repository version of the conflict is gone');
            await writeFile('files', path, bytes);
          }
        } else if (choice !== 'mine') {
          throw new TypeError('choose mine or theirs');
        } else if (conflict.theirs !== null) {
          const bytes = await storedBlob(['theirs', ...path.split('/')], conflict.theirs);
          if (bytes !== null) await storeBase(path, bytes);
        }
        await removePath(root, ['theirs', ...path.split('/')]);
        const conflicts = dict(m.conflicts);
        delete conflicts[path];
        await saveMeta({ ...m, conflicts });
      }),

    /**
     * Commit and push the phone's changes in one: one commit on top of the commit the copy was read at. Refused while a
     * conflict is open or when there is nothing to commit. Returns the new commit id.
     */
    commit: (gh, message) =>
      serial(async () => {
        const m = await requireRepo();
        if (Object.keys(m.conflicts).length > 0) throw new WorkingCopyError('conflicts', 'settle the conflicts first');
        const list = await changes(m);
        if (list.length === 0) throw new WorkingCopyError('nothing', 'nothing to commit');
        const additions = [];
        const deletions = [];
        for (const c of list) {
          if (c.kind === 'deleted') deletions.push(c.path);
          else additions.push({ path: c.path, bytes: await readBytes(root, ['files', ...c.path.split('/')]) });
        }
        const oid = await gh.commit(m.source.repo, m.source.branch, m.head, message, { additions, deletions });
        const base = dict(m.base);
        for (const c of list) {
          if (c.kind === 'deleted') delete base[c.path];
          else base[c.path] = c.sha;
        }
        await saveMeta({ ...m, head: oid, base });
        for (const c of list) await dropBase(c.path);
        return oid;
      }),

    /** Write every file of the copy into a folder the person picked (read and write). */
    exportTo: (target) =>
      serial(async () => {
        await requireMeta();
        let count = 0;
        for await (const [path, bytes] of walkFiles(await sub(root, 'files', false), '')) {
          if (!kept(path)) continue;
          await writeBytes(target, path.split('/'), bytes);
          count += 1;
        }
        return count;
      }),

    /** Delete the whole copy: files, conflicts and state. */
    forget: () => serial(() => clearAll(root)),
  };
}

// -- the storage under the root -------------------------------------------------------------------------------------

async function sub(dir, name, create) {
  try {
    return await dir.getDirectoryHandle(name, { create });
  } catch (err) {
    if (!create && err?.name === 'NotFoundError') return null;
    throw err;
  }
}

async function readBytes(root, segments) {
  let dir = root;
  for (const s of segments.slice(0, -1)) {
    dir = await sub(dir, s, false);
    if (!dir) return null;
  }
  try {
    const handle = await dir.getFileHandle(segments.at(-1));
    return new Uint8Array(await (await handle.getFile()).arrayBuffer());
  } catch (err) {
    if (err?.name === 'NotFoundError' || err?.name === 'TypeMismatchError') return null;
    throw err;
  }
}

async function readText(root, name) {
  const bytes = await readBytes(root, [name]);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

async function writeBytes(root, segments, bytes) {
  let dir = root;
  for (const s of segments.slice(0, -1)) dir = await sub(dir, s, true);
  const handle = await dir.getFileHandle(segments.at(-1), { create: true });
  const stream = await handle.createWritable();
  try {
    await stream.write(bytes);
    await stream.close();
  } catch (err) {
    if (typeof stream.abort === 'function') await stream.abort(err).catch(() => undefined);
    throw err;
  }
}

async function removePath(root, segments) {
  let dir = root;
  for (const s of segments.slice(0, -1)) {
    dir = await sub(dir, s, false);
    if (!dir) return;
  }
  try {
    await dir.removeEntry(segments.at(-1));
  } catch (err) {
    if (err?.name !== 'NotFoundError') throw err;
  }
}

async function clearAll(root) {
  for (const name of ['files', 'theirs', 'base', META_FILE]) {
    try {
      await root.removeEntry(name, { recursive: true });
    } catch (err) {
      if (err?.name !== 'NotFoundError') throw err;
    }
  }
}

/** Every file under `dir` as `[path, bytes]`, depth first. */
async function* walkFiles(dir, prefix) {
  if (!dir) return;
  for await (const entry of dir.values()) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.kind === 'directory') yield* walkFiles(entry, path);
    else yield [path, new Uint8Array(await (await entry.getFile()).arrayBuffer())];
  }
}

/** Every file handle under a picked folder as `[path, handle]`, without hidden folders and files. */
async function* walkHandles(dir, prefix) {
  for await (const entry of dir.values()) {
    if (entry.name.startsWith('.')) continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.kind === 'directory') yield* walkHandles(entry, path);
    else yield [path, entry];
  }
}

function storageError(err) {
  if (err?.name === 'QuotaExceededError') return new WorkingCopyError('full', 'the storage of the phone is full');
  return err;
}

/** A map of paths without a prototype: a file named `constructor` or `__proto__` is a path like any other. */
function dict(from = {}) {
  return Object.assign(Object.create(null), from);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
