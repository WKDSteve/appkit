// The types of write-back.js: what an engine changed, written into the picked folder.

import type { WritableDirHandle } from './folder.js';
import type { FileStamp, FolderChanges, FolderSelection, LoadedFolder } from './folder-files.js';

/**
 * What the page knows of a file on disk: what it looked like when it was read, and a digest of its bytes. For a stub
 * the digest is the stub's (the real bytes were never read): the file on disk is judged by its stamp alone.
 */
export interface BaselineEntry extends FileStamp {
  digest: string;
  stub?: boolean;
}

/** Path relative to the folder -> the state of the file on disk as the page last knew it. */
export type Baseline = Map<string, BaselineEntry>;

export type Hash = (bytes: Uint8Array) => Promise<string>;

/** SHA-256 of the bytes as lowercase hex. */
export const sha256Hex: Hash;
/** The baseline of a folder that was just read. */
export function makeBaseline(folder: Pick<LoadedFolder, 'files' | 'stamps' | 'stubs'>, hash?: Hash): Promise<Baseline>;
/** Why `path` is not one the write-back writes (not plain, or not what the selection reads), or null. */
export function refusalOfPath(select: FolderSelection, path: string): string | null;

export type ConflictReason =
  /** The file was changed on disk since it was read (time, size or content). */
  | 'changed'
  /** The file is gone from the disk. */
  | 'removed'
  /** A file or folder is on the disk where the engine made a new file. */
  | 'exists';

export interface Conflict {
  path: string;
  reason: ConflictReason;
}

export type WriteBackResult =
  /** Everything is in the folder and read back; the baseline has moved on. */
  | { status: 'written'; written: string[]; removed: string[] }
  /** The folder is not what the page read. Nothing was written, or everything was taken back. */
  | { status: 'conflict'; conflicts: Conflict[]; message: string }
  /**
   * Nothing was written: the change is not one this page writes. `internal` is true when the list of changes itself is
   * not consistent (a file named twice, bytes missing, a file the page never read): a fault of the page, not a place the
   * person may not write.
   */
  | { status: 'refused'; message: string; internal?: boolean }
  /**
   * A write or the read-back went wrong. `undone` is true when everything that had been done was taken back; otherwise
   * `leftover` names what may differ from before. The baseline is NOT updated: read the folder again.
   */
  | { status: 'failed'; message: string; undone: boolean; leftover: string[] };

/** A change as `refuse` sees it: the lists sorted, the bytes of the added and modified files, the state before. */
export interface ProposedChange extends Readonly<FolderChanges> {
  files: ReadonlyMap<string, Uint8Array>;
  baseline: ReadonlyMap<string, BaselineEntry>;
}

export interface WriteBackInput {
  root: WritableDirHandle;
  /** The selection the folder was read with: nothing is written where nothing is read. */
  select: FolderSelection;
  /** Updated in place when (and only when) the result is `written`. */
  baseline: Baseline;
  /** What the engine changed (`FolderMount.changes`). */
  changes: FolderChanges;
  /** The bytes of every added and modified file. */
  files: ReadonlyMap<string, Uint8Array>;
  /** The `maxFileBytes` the folder is read with (default: the reader's): a larger file is refused. */
  maxFileBytes?: number;
  /** What the app itself does not write: a sentence for the person, or null. Asked before anything is written. */
  refuse?(change: ProposedChange): string | null | undefined;
  hash?: Hash;
}

/** Write what the engine changed into the folder. Never throws: every way it can end is a `WriteBackResult`. */
export function writeBack(input: WriteBackInput): Promise<WriteBackResult>;
