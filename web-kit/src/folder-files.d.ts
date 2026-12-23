// The types of folder-files.js: the files of a picked folder, their mount in the VM, what changed since.

import type { DirHandleLike, FileHandleLike } from './folder.js';
import type { MemFs } from './lua-vm.js';

export interface FolderLimits {
  maxFiles: number;
  /** A larger file is skipped and reported, not read. */
  maxFileBytes: number;
  maxTotalBytes: number;
  maxDepth: number;
}

export const DEFAULT_LIMITS: Readonly<FolderLimits>;

/**
 * Which files of the folder count: the app's. Every path is relative to the folder, `/` separated. The reader, the look
 * at the folder and the write-back ask the same selection.
 */
export interface FolderSelection {
  /**
   * Whether the folder at `path` is entered; `'all'`: every file below it counts, `file` is not asked there (`dir` still
   * is, for the folders in it). `siblings` are the entries beside the folder (itself among them); the write-back has
   * none to give, a selection that needs them must be at least as strict or as free without.
   */
  dir(path: string, siblings?: readonly (DirHandleLike | FileHandleLike)[]): boolean | 'all';
  /** Whether the file at `path` counts. */
  file(path: string): boolean;
  /** Whether the VM holds only a stub of this file (`stubOf`): its name, never its content. */
  stub?(path: string, size: number): boolean;
}

export interface SkippedFile {
  path: string;
  reason: 'name' | 'too-large' | 'unreadable';
}

/** What the folder said about a file when it was read: the write-back compares the file on disk with it. */
export interface FileStamp {
  /** The size of the bytes that were read (of the real file, for a stub). */
  size: number;
  /** `File.lastModified` of the file those bytes came from; undefined when the handle does not tell. */
  lastModified: number | undefined;
}

export interface LoadedFolder {
  /** Path relative to the folder, `/` separated -> bytes. */
  files: Map<string, Uint8Array>;
  /** The stamp each file of `files` had when it was read. */
  stamps: Map<string, FileStamp>;
  /** The files of `files` that are stubs. */
  stubs: Set<string>;
  skipped: SkippedFile[];
  totalBytes: number;
}

/** The folder is over a budget: nothing is returned, because a part would mislead. */
export class FolderLimitError extends Error {
  readonly limit: keyof FolderLimits;
  constructor(limit: keyof FolderLimits, message: string);
}

/** Files as the record a worker message carries: without a prototype, so that a file may be named `__proto__`. */
export function filesRecord(entries: Iterable<readonly [string, Uint8Array]>): Record<string, Uint8Array>;
/** A name that may become one segment of a path inside the VM. */
export function safeName(name: unknown): name is string;
/** A name a new file or folder may get: one every system can hold (no device name of Windows, no dot at the end, ...). */
export function portableName(name: unknown): name is string;
/** For a selection's `dir`: neither a hidden folder nor `node_modules`. */
export function plainDir(path: string): boolean;
/** The selection, or a TypeError when it lacks `dir` or `file`. */
export function checkSelection(select: FolderSelection): FolderSelection;
export function stubOf(path: string): Uint8Array;
/** The path a stub stands for; null for any other bytes. */
export function stubPath(bytes: Uint8Array): string | null;
/** Read the folder into memory. Throws `FolderLimitError` when it is over a budget. */
export function readFolder(root: DirHandleLike, select: FolderSelection, limits?: Partial<FolderLimits>): Promise<LoadedFolder>;
/** One file by its exact path, as the folder holds it now; with `head` the start of a file that is too large. */
export function readFileAt(
  root: DirHandleLike,
  path: string,
  maxBytes: number,
  head?: boolean,
): Promise<{ bytes: Uint8Array; truncated?: true } | 'missing' | 'too_large'>;
/** The bytes without a character of UTF-8 the end cut in two. */
export function cutAtCharacter(bytes: Uint8Array): Uint8Array;
export function stampText(size: number, lastModified: number | undefined): string;
/** Every file `readFolder` would take -> its size and time (`stampText`), or `unreadable`; no content is read. */
export function folderStamps(root: DirHandleLike, select: FolderSelection, limits?: Partial<FolderLimits>): Promise<Map<string, string>>;
/** A short text that is the same for the same files with the same sizes and times (for `watchFolder` of watch.js). */
export function signatureOf(stamps: ReadonlyMap<string, string>): string;

export interface FolderChanges {
  /** Paths relative to the folder, sorted. */
  added: string[];
  modified: string[];
  removed: string[];
  /** Folders that held files of the loaded state and are gone from the VM (renamed or removed). */
  removedDirs: string[];
}

/** A folder in the VM's file system and the state it was loaded in. */
export class FolderMount {
  constructor(fs: MemFs, root: string);
  readonly fs: MemFs;
  readonly root: string;
  /** Replace whatever the root holds with `files` and remember it as the loaded state. */
  load(files: ReadonlyMap<string, Uint8Array>): void;
  /** What the engine changed since the last `load` or `accept`. */
  changes(): FolderChanges;
  /** The current bytes of a file in the VM, or undefined when there is none. */
  read(rel: string): Uint8Array | undefined;
  /** The current state (with `only`: of just those files) is the loaded one: call it after the write-back. */
  accept(only?: FolderChanges): void;
}
