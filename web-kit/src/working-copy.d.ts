// The types of working-copy.js: a folder or a repository kept in the app's own storage, with its changes, a pull
// that never overwrites and one commit through appkit-web/github.

import type { DirHandleLike, WritableDirHandle } from './folder.js';
import type { GitHubClient } from './github.js';

export const META_SCHEMA: number;
export const META_FILE: string;
export const MAX_FILE_BYTES: number;
export const MAX_FILES: number;

export type WorkingCopyErrorKind = 'empty' | 'full' | 'conflicts' | 'not-kept' | 'no-repository' | 'nothing' | 'damaged' | 'not-stored';

export class WorkingCopyError extends Error {
  constructor(kind: WorkingCopyErrorKind, message: string);
  readonly kind: WorkingCopyErrorKind;
}

export function gitBlobSha(bytes: Uint8Array, subtle?: SubtleCrypto): Promise<string>;
/** The bytes of blobs by their id, each as Git has it (a text GitHub changed is fetched raw). */
export function blobContents(
  gh: Pick<GitHubClient, 'blobs' | 'blobBytes'>,
  repo: string,
  files: readonly { sha: string }[],
  digest?: (bytes: Uint8Array) => Promise<string>,
): Promise<Map<string, Uint8Array>>;
export function askToPersist(storage?: Pick<StorageManager, 'persist' | 'persisted'>): Promise<'granted' | 'refused' | 'unknown'>;

export type Source = { kind: 'github'; repo: string; branch: string } | { kind: 'folder'; name: string };

export interface CopyInfo {
  source: Source;
  /** The commit the copy was read at (`null` for a folder). */
  head: string | null;
  /** When it was read last (ms since 1970). */
  readAt: number | null;
  files: number;
  /** The paths with an open conflict. */
  conflicts: string[];
}

export interface FileChange {
  path: string;
  kind: 'added' | 'modified' | 'deleted';
  /** The blob id of the phone's version (`null`: deleted). */
  sha: string | null;
}

export interface WorkingCopy {
  info(): Promise<CopyInfo | null>;
  loadFromGitHub(gh: GitHubClient, repo: string, branch: string, now?: number): Promise<{ files: number }>;
  loadFromFolder(folder: DirHandleLike, now?: number): Promise<{ files: number; skipped: { notKept: number; tooBig: number } }>;
  read(path: string): Promise<Uint8Array | null>;
  write(path: string, content: string | Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
  /** The version read from the repository (`null`: it has no such file); kept, else fetched with `gh`. */
  base(path: string, gh?: GitHubClient | null): Promise<Uint8Array | null>;
  list(): Promise<string[]>;
  status(): Promise<FileChange[]>;
  pull(gh: GitHubClient, now?: number): Promise<{ head: string; taken: string[]; conflicts: string[] }>;
  theirs(path: string): Promise<Uint8Array | null>;
  resolve(path: string, choice: 'mine' | 'theirs'): Promise<void>;
  commit(gh: GitHubClient, message: { headline: string; body?: string }): Promise<string>;
  exportTo(target: WritableDirHandle): Promise<number>;
  forget(): Promise<void>;
}

export function workingCopy(options: {
  root: WritableDirHandle;
  keep: (path: string) => boolean;
  digest?: (bytes: Uint8Array) => Promise<string>;
}): WorkingCopy;
