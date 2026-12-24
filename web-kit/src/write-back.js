// Writing what an engine changed back into the folder the person chose (File System Access API), without ever
// overwriting something the page has not seen.
//
// The engine works on a copy of the folder in the VM's memory. This module takes the list of what it changed (added,
// modified, removed files with their bytes: `FolderMount.changes` of folder-files.js) and applies it to the real folder,
// in three steps:
//
//   1. Check, write nothing. Every file the change touches is compared with what the page read: a file to change or
//      remove must still have the time, the size and the content it had (the digest of the bytes read), a file to add
//      must not be there. Any difference is a CONFLICT and nothing is written. Refused, also before any write: a path
//      that is not plain, a place the app's selection does not read, a new name another system could not hold (a device
//      name of Windows, a trailing dot, ...; a file that is moved may keep the names it has, and a new one may go
//      into a folder that is there), a file larger than the page reads, what the app itself refuses, and a folder the
//      engine moved away that still holds files this page never saw.
//   2. Write. New files and changed files first, removals last (a failure before the removals leaves the old files).
//      A file is written through `createWritable`, which the browser commits atomically on `close`. Right before each
//      write or removal the file is looked at once more (time and size), and before a new file is made it is looked at
//      that nothing is there; a change found by one of these looks is a CONFLICT too, found late. A file the VM holds as
//      a stub (`stubOf`: its name, not its bytes) is moved or removed on disk, never written: a stub the browser cannot
//      move stops the write. Any other failure in the middle undoes what was done (files written are removed or given
//      their old bytes back, moved and removed files are put back). The way back overwrites and removes nothing of
//      somebody else either: a file saved since, or made since where an old one goes, stays as it is; what is not
//      undone is told.
//   3. Read back. Every file written is read once more, its bytes compared with what was meant to be written, and its
//      time taken as the new state. Only then the baseline moves on.
//
// What this cannot do: the API has no compare-and-swap. A program that changes a file in the few milliseconds between
// the last look and the write wins or loses silently; the looks right before each write make that window small, not
// empty. A file the change does not touch is not checked: an index the engine wrote anew is made from the state the
// page read (the next write makes it again).

import { checkSelection, DEFAULT_LIMITS, portableName, safeName, stubPath } from './folder-files.js';

/** SHA-256 of the bytes as lowercase hex (`crypto.subtle`; a secure context has it, so does `file://` in Chrome). */
export const sha256Hex = async (bytes) => {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', copy));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
};

/** The baseline of a folder that was just read. */
export async function makeBaseline(folder, hash = sha256Hex) {
  const out = new Map();
  for (const [path, bytes] of folder.files) {
    const stamp = folder.stamps.get(path);
    out.set(path, {
      size: stamp?.size ?? bytes.byteLength,
      lastModified: stamp?.lastModified,
      digest: await hash(bytes),
      ...(folder.stubs.has(path) ? { stub: true } : {}),
    });
  }
  return out;
}

function errName(error) {
  return typeof error === 'object' && error !== null && typeof error.name === 'string' ? error.name : '';
}

function describe(error) {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim().slice(0, 160);
}

/** Why `path` (relative to the folder) is not one the write-back writes, or null. */
export function refusalOfPath(select, path) {
  const segments = path.split('/');
  if (path === '' || !segments.every(safeName)) {
    return `${JSON.stringify(path.slice(0, 80))} is not a plain path inside the folder`;
  }
  let all = false;
  for (let i = 1; i < segments.length; i++) {
    const enter = select.dir(segments.slice(0, i).join('/'));
    if (!enter) return `${path} is not a place this page reads or writes`;
    all ||= enter === 'all';
  }
  return all || select.file(path) ? null : `${path} is not a place this page reads or writes`;
}

/** Why the folder `path` is not one the write-back removes, or null. */
function refusalOfDir(select, path) {
  const segments = path.split('/');
  if (path === '' || !segments.every(safeName)) {
    return `${JSON.stringify(path.slice(0, 80))} is not a plain path inside the folder`;
  }
  const outside = segments.some((_, i) => !select.dir(segments.slice(0, i + 1).join('/')));
  return outside ? `${path} is not a place this page reads or writes` : null;
}

/** The folder changed under the write, between the check and the turn of one file: a conflict, found late. */
class ChangedWhileWriting extends Error {
  constructor(conflict) {
    super(
      `${conflict.path} ${conflict.reason === 'removed' ? 'was removed' : conflict.reason === 'exists' ? 'appeared' : 'was changed'} while writing`,
    );
    this.name = 'ChangedWhileWriting';
    this.conflict = conflict;
  }
}

/** The folder at `segments` below `root`; null when it is not there (and `create` is off). */
async function dirAt(root, segments, create) {
  let at = root;
  for (const segment of segments) {
    try {
      at = await at.getDirectoryHandle(segment, create ? { create: true } : undefined);
    } catch (error) {
      if (!create && errName(error) === 'NotFoundError') return null;
      throw error;
    }
  }
  return at;
}

/** The file handle at `path`, or null when nothing is there. A folder or file in its way throws TypeMismatchError. */
async function fileAt(root, path) {
  const segments = path.split('/');
  const parent = await dirAt(root, segments.slice(0, -1), false);
  if (!parent) return null;
  try {
    return await parent.getFileHandle(segments[segments.length - 1]);
  } catch (error) {
    if (errName(error) === 'NotFoundError') return null;
    throw error;
  }
}

/** A file at `path` (made empty when new), its folders made as needed. */
async function createAt(root, path) {
  const segments = path.split('/');
  const parent = await dirAt(root, segments.slice(0, -1), true);
  return parent.getFileHandle(segments[segments.length - 1], { create: true });
}

async function readBytes(handle) {
  const file = await handle.getFile();
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { bytes, stamp: { size: bytes.byteLength, lastModified: file.lastModified } };
}

function sameStamp(a, b) {
  return a.size === b.size && a.lastModified === b.lastModified;
}

async function writeFile(handle, bytes) {
  const stream = await handle.createWritable({ keepExistingData: false });
  try {
    await stream.write(bytes);
    await stream.close();
  } catch (error) {
    // The browser keeps the old file until `close` succeeded: an abort drops the swap file.
    try {
      await stream.abort?.(error);
    } catch {
      // nothing more to do about it
    }
    throw error;
  }
}

/** A file in the folder that is not hidden and not among those about to be removed (hidden folders are left alone). */
async function unseenEntry(dir, prefix, removing) {
  for await (const entry of dir.values()) {
    const path = prefix + entry.name;
    if (entry.kind === 'directory') {
      if (entry.name.startsWith('.')) continue;
      const found = await unseenEntry(entry, `${path}/`, removing);
      if (found) return found;
    } else if (!removing.has(path) && !entry.name.startsWith('.')) {
      return path;
    }
  }
  return null;
}

/** Write what the engine changed into the folder. Never throws: every way it can end is a `WriteBackResult`. */
export async function writeBack(input) {
  try {
    return await run(input);
  } catch (error) {
    // Reached only by something that went wrong before the first write (run() reports its own failures after that).
    return { status: 'failed', message: describe(error), undone: true, leftover: [] };
  }
}

async function run(input) {
  const { root, baseline, changes, files } = input;
  const hash = input.hash ?? sha256Hex;
  const select = checkSelection(input.select);
  const maxFileBytes = input.maxFileBytes ?? DEFAULT_LIMITS.maxFileBytes;
  const added = changes.added.toSorted();
  const modified = changes.modified.toSorted();
  const removed = changes.removed.toSorted();
  // The deepest first: a folder is empty only after the folders in it are gone.
  const removedDirs = changes.removedDirs.toSorted((a, b) => b.split('/').length - a.split('/').length || (a < b ? -1 : 1));
  const all = [...added, ...modified, ...removed];
  if (new Set(all).size !== all.length) {
    return { status: 'refused', message: 'a file is named twice in the list of changes', internal: true };
  }

  // ── 1. check, write nothing ──────────────────────────────────────────────────
  for (const path of all) {
    const why = refusalOfPath(select, path);
    if (why) return { status: 'refused', message: why };
  }
  for (const path of removedDirs) {
    const why = refusalOfDir(select, path);
    if (why) return { status: 'refused', message: why };
  }
  // Only where something new is made: a name that is on the disk already is one its system can hold, also in another
  // folder (a file that is moved with the name it has). The folders that hold a file of the baseline are there too.
  const known = new Set(removed.flatMap((path) => path.split('/')));
  const folders = new Set();
  for (const path of baseline.keys()) {
    for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) folders.add(path.slice(0, at));
  }
  for (const path of added) {
    const segments = path.split('/');
    const name = segments.find(
      (segment, i) => !known.has(segment) && !portableName(segment) && !folders.has(segments.slice(0, i + 1).join('/')),
    );
    if (name !== undefined) {
      return { status: 'refused', message: `${path}: ${JSON.stringify(name)} is a name not every system can hold (Windows)` };
    }
  }
  for (const path of [...added, ...modified]) {
    if (!files.has(path)) return { status: 'refused', message: `the bytes of ${path} are missing`, internal: true };
    // The next read would leave it out, and with it what was just written.
    if (files.get(path).byteLength > maxFileBytes) {
      return { status: 'refused', message: `${path} would be larger than this page reads (${maxFileBytes} bytes)` };
    }
  }
  for (const path of [...modified, ...removed]) {
    if (!baseline.has(path)) return { status: 'refused', message: `${path} was never read from the folder`, internal: true };
  }
  // A stub is written nowhere: a new one is a file the engine moved (its old place is among the removed files), a changed
  // one is no change an engine makes.
  const stubs = new Map(); // new path -> the path of the real file it stands for
  for (const path of modified) {
    if (stubPath(files.get(path)) !== null) {
      return { status: 'refused', message: `${path} is a file whose content the page does not hold: it is not written`, internal: true };
    }
  }
  for (const path of added) {
    const bytes = files.get(path);
    if (stubPath(bytes) === null) continue;
    // The file it stands for: a removed stub with the same bytes. Not the path written in it: a file moved once in this
    // session lies under its new name, while its stub still names the place it was read from.
    const digest = await hash(bytes);
    const from = removed.find((r) => baseline.get(r)?.stub && baseline.get(r)?.digest === digest);
    if (from === undefined) {
      return { status: 'refused', message: `${path} is a file whose content the page does not hold: it is not written`, internal: true };
    }
    stubs.set(path, from);
  }

  const refused = input.refuse?.({ added, modified, removed, removedDirs, files, baseline });
  if (refused) return { status: 'refused', message: String(refused) };

  const conflicts = [];
  const old = new Map();
  for (const path of added) {
    try {
      if (await fileAt(root, path)) conflicts.push({ path, reason: 'exists' });
    } catch (error) {
      // A file where a folder is needed, or a folder where the file goes: something is there.
      if (errName(error) !== 'TypeMismatchError') throw error;
      conflicts.push({ path, reason: 'exists' });
    }
  }
  for (const path of [...modified, ...removed]) {
    const entry = baseline.get(path);
    let there;
    try {
      there = await fileAt(root, path);
    } catch (error) {
      if (errName(error) !== 'TypeMismatchError') throw error;
      conflicts.push({ path, reason: 'changed' });
      continue;
    }
    if (!there) {
      conflicts.push({ path, reason: 'removed' });
      continue;
    }
    // A file held as a stub is judged by its stamp: its bytes were never read to compare with, and they are
    // not read now (a video of a gigabyte): its way back is a move, not a write.
    if (entry.stub) {
      const file = await there.getFile();
      if (!sameStamp({ size: file.size, lastModified: file.lastModified }, entry)) conflicts.push({ path, reason: 'changed' });
      continue;
    }
    const now = await readBytes(there);
    if (!sameStamp(now.stamp, entry) || (await hash(now.bytes)) !== entry.digest) {
      conflicts.push({ path, reason: 'changed' });
      continue;
    }
    old.set(path, now.bytes);
  }
  if (conflicts.length > 0) {
    const shown = conflicts.slice(0, 5).map((c) => `${c.path} (${c.reason})`);
    const more = conflicts.length > shown.length ? ` and ${conflicts.length - shown.length} more` : '';
    return {
      status: 'conflict',
      conflicts,
      message: `the folder changed since it was read, nothing was written: ${shown.join(', ')}${more}`,
    };
  }

  // A folder the engine got rid of (moved with what is in it) must not hold files this page never saw: the engine moved
  // the folder with everything in it, this module only knows the files it read, and the rest would stay behind.
  const removing = new Set(removed);
  for (const dir of removedDirs) {
    const handle = await dirAt(root, dir.split('/'), false);
    if (!handle) continue;
    const found = await unseenEntry(handle, `${dir}/`, removing);
    if (found) {
      return {
        status: 'refused',
        message: `${found} lies in a folder that would be moved or removed, and this page does not read it: nothing was written, make this change outside of the page`,
      };
    }
  }

  // ── 2. write ─────────────────────────────────────────────────────────────────
  const digests = new Map();
  for (const path of [...added, ...modified]) digests.set(path, await hash(files.get(path)));

  const empty = await hash(new Uint8Array(0));

  const steps = [];
  const madeDirs = [];
  const wrote = new Map(); // path -> digest of the bytes written
  const gone = [];
  const moved = new Set(); // removed files that were moved to their new name

  /** The folder a new file goes into; folders made on the way are remembered, to be taken back. */
  async function parentFor(path) {
    const segments = path.split('/');
    let at = root;
    for (const segment of segments.slice(0, -1)) {
      try {
        at = await at.getDirectoryHandle(segment);
      } catch (error) {
        if (errName(error) !== 'NotFoundError') throw error;
        const parent = at;
        at = await parent.getDirectoryHandle(segment, { create: true });
        madeDirs.push({ parent, name: segment });
      }
    }
    return { parent: at, name: segments[segments.length - 1] };
  }

  /** Right before a change: the file is still what the check saw. */
  async function stillThere(path) {
    const entry = baseline.get(path);
    let handle;
    try {
      handle = await fileAt(root, path);
    } catch (error) {
      if (errName(error) !== 'TypeMismatchError') throw error;
      throw new ChangedWhileWriting({ path, reason: 'changed' });
    }
    if (!handle) throw new ChangedWhileWriting({ path, reason: 'removed' });
    const file = await handle.getFile();
    if (!sameStamp({ size: file.size, lastModified: file.lastModified }, entry)) {
      throw new ChangedWhileWriting({ path, reason: 'changed' });
    }
  }

  /** Right before a file is made: nothing is there (the check saw nothing, someone may have made it since). */
  async function stillAbsent(parent, name, path) {
    try {
      await parent.getFileHandle(name);
    } catch (error) {
      if (errName(error) === 'NotFoundError') return;
      if (errName(error) !== 'TypeMismatchError') throw error;
    }
    throw new ChangedWhileWriting({ path, reason: 'exists' });
  }

  async function digestAt(path) {
    const handle = await fileAt(root, path);
    return handle ? hash((await readBytes(handle)).bytes) : null;
  }

  /** On the way back: remove a file this run made, if it still holds what this run put there (one of `known`). */
  async function removeOwn(parent, name, path, known) {
    const now = await digestAt(path);
    if (now === null) return; // somebody removed it already
    if (!known.includes(now)) throw new Error('changed meanwhile');
    await parent.removeEntry(name);
  }

  /** On the way back: nothing may lie where an old file goes. True when the old file itself is there again. */
  async function isBack(path) {
    const now = await digestAt(path);
    if (now !== null && now !== baseline.get(path).digest) throw new Error('made anew meanwhile');
    return now !== null;
  }

  async function undoAll(cause, at) {
    const leftover = [];
    for (const step of steps.toReversed()) {
      try {
        await step.undo();
      } catch {
        leftover.push(step.path);
      }
    }
    for (const made of madeDirs.toReversed()) {
      try {
        await made.parent.removeEntry(made.name);
      } catch {
        // a folder that stays (not empty, or gone) does no harm
      }
    }
    return {
      status: 'failed',
      message: `writing ${at} failed: ${describe(cause)}${leftover.length ? '; not taken back: ' + leftover.join(', ') : ''}`,
      undone: leftover.length === 0,
      leftover,
    };
  }

  let at = '';
  try {
    for (const path of added) {
      at = path;
      const { parent, name } = await parentFor(path);
      await stillAbsent(parent, name, path);
      // A new file that is a removed file under another name is moved when the browser can; else it is written and the
      // old one removed below.
      // For a stub it is the file found above: a text with the same bytes as the stub is another file.
      const from = stubs.get(path) ?? removed.find((r) => !moved.has(r) && baseline.get(r).digest === digests.get(path));
      const source = from === undefined ? null : await fileAt(root, from);
      if (from !== undefined && source?.move) {
        let done = false;
        try {
          await stillThere(from);
          await source.move(parent, name);
          done = true;
        } catch (error) {
          // The source changed after the check: not a failed move, a conflict; the copy below must not take it over.
          if (error instanceof ChangedWhileWriting) throw error;
          // A move is one step in the browser; if the source is gone, it happened after all.
          done = (await fileAt(root, from)) === null && (await fileAt(root, path)) !== null;
        }
        if (done) {
          moved.add(from);
          const oldBytes = old.get(from);
          steps.push({
            path,
            async undo() {
              if (oldBytes === undefined) {
                // a stub: the real file is moved back, as it was moved (its bytes are not in the page)
                // An edit of it moves along; only a file somebody made at its old place would be lost.
                if (await fileAt(root, from)) throw new Error('made anew meanwhile');
                const back = await fileAt(root, path);
                const segments = from.split('/');
                const home = await dirAt(root, segments.slice(0, -1), true);
                if (!back?.move) throw new Error('cannot be moved back');
                await back.move(home, segments[segments.length - 1]);
                return;
              }
              // Both places are looked at before either is touched: a file edited under its new name stays there.
              const ours = digests.get(path);
              const now = await digestAt(path);
              if (now !== null && now !== ours) throw new Error('changed meanwhile');
              if (!(await isBack(from))) await writeFile(await createAt(root, from), oldBytes);
              await removeOwn(parent, name, path, [ours]);
            },
          });
          wrote.set(path, digests.get(path));
          continue;
        }
      }
      // A stub that could not be moved: its bytes are a name, not the content. Nothing of it is written.
      if (stubs.has(path)) throw new Error(`the file ${stubs.get(path)} could not be moved (this browser cannot move files)`);
      await stillAbsent(parent, name, path);
      const handle = await parent.getFileHandle(name, { create: true });
      // Until the write is through the file is the empty one made here; afterwards an empty one is somebody's edit.
      const known = [digests.get(path), empty];
      steps.push({
        path,
        undo: () => removeOwn(parent, name, path, known),
      });
      await writeFile(handle, files.get(path));
      known.pop();
      wrote.set(path, digests.get(path));
    }
    for (const path of modified) {
      at = path;
      await stillThere(path);
      const handle = await fileAt(root, path);
      const oldBytes = old.get(path);
      const before = baseline.get(path).digest;
      const ours = digests.get(path);
      steps.push({
        path,
        async undo() {
          const now = await digestAt(path);
          // Still the old file (the write never happened): nothing to give back. Something else: leave it alone.
          if (now === before) return;
          if (now !== ours) throw new Error('changed meanwhile');
          await writeFile(await createAt(root, path), oldBytes);
        },
      });
      await writeFile(handle, files.get(path));
      wrote.set(path, ours);
    }
    for (const path of removed) {
      if (moved.has(path)) {
        gone.push(path);
        continue;
      }
      at = path;
      await stillThere(path);
      const oldBytes = old.get(path);
      const segments = path.split('/');
      const parent = await dirAt(root, segments.slice(0, -1), false);
      await parent.removeEntry(segments[segments.length - 1]);
      gone.push(path);
      steps.push({
        path,
        async undo() {
          // A removed file the page holds as a stub is not given back: the page never held its bytes (the removals come
          // last, after every write, so that only a removal after it can fail).
          if (oldBytes === undefined) throw new Error('a file whose content the page does not hold cannot be given back');
          if (!(await isBack(path))) await writeFile(await createAt(root, path), oldBytes);
        },
      });
    }
  } catch (error) {
    const undone = await undoAll(error, at);
    if (error instanceof ChangedWhileWriting && undone.status === 'failed' && undone.undone) {
      // Found late, taken back completely: the same answer as a conflict found by the check, so the person retries.
      const { path, reason } = error.conflict;
      return {
        status: 'conflict',
        conflicts: [error.conflict],
        message: `the folder changed while writing, everything was taken back: ${path} (${reason})`,
      };
    }
    return undone;
  }

  // Folders the engine removed that are empty now. One that is not empty stays; that is no failure.
  for (const dir of removedDirs) {
    const segments = dir.split('/');
    try {
      const parent = await dirAt(root, segments.slice(0, -1), false);
      await parent?.removeEntry(segments[segments.length - 1]);
    } catch {
      // not empty (a hidden file), or not there
    }
  }

  // ── 3. read back ─────────────────────────────────────────────────────────────
  const next = new Map();
  for (const [path, digest] of wrote) {
    try {
      const handle = await fileAt(root, path);
      if (!handle) throw new Error('is not there');
      const from = stubs.get(path);
      if (from !== undefined) {
        // A moved stub: the same file under its new name, judged by its size as before (not read).
        const file = await handle.getFile();
        if (file.size !== baseline.get(from).size) throw new Error('is not the file that was moved');
        next.set(path, { size: file.size, lastModified: file.lastModified, digest, stub: true });
        continue;
      }
      const now = await readBytes(handle);
      if ((await hash(now.bytes)) !== digest) throw new Error('does not hold what was written');
      next.set(path, { size: now.stamp.size, lastModified: now.stamp.lastModified, digest });
    } catch (error) {
      // The files are written and not taken back: another program may have written there meanwhile, and giving the old
      // bytes back could destroy that. The baseline stays; the caller reads the folder again.
      return {
        status: 'failed',
        message: `${path} could not be verified after writing: ${describe(error)}`,
        undone: false,
        leftover: [path],
      };
    }
  }
  for (const [path, entry] of next) baseline.set(path, entry);
  for (const path of gone) baseline.delete(path);
  return { status: 'written', written: [...wrote.keys()], removed: gone };
}
