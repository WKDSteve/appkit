// The types of github.js: a repository on GitHub as a phone page uses it, over api.github.com only.

export const API: 'https://api.github.com';
export const TIMEOUT_MS: number;
export const BLOB_BATCH: number;
export const MAX_REPO_PAGES: number;
export const COMPARE_LIMIT: number;
export const MAX_TOKEN_NAME: number;
export const TOKEN_DAYS: number;

export type GitHubErrorKind =
  | 'unreachable'
  | 'timeout'
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'rate-limited'
  | 'head-moved'
  | 'too-big'
  | 'refused'
  | 'shape';

export class GitHubError extends Error {
  constructor(kind: GitHubErrorKind, message: string, details?: { status?: number; resetAt?: number });
  readonly kind: GitHubErrorKind;
  /** The HTTP status, when there was one. */
  readonly status: number | undefined;
  /** For `rate-limited`: when GitHub takes requests again (ms since 1970). */
  readonly resetAt: number | undefined;
}

/** The prefilled page on GitHub that makes a fine-grained token (90 days, contents read or write, metadata read). */
export function tokenTemplateUrl(options: { name: string; description?: string; write: boolean }): string;
export function splitRepo(fullName: string): { owner: string; name: string };
export function validBranch(branch: unknown): boolean;
export function writablePath(path: unknown): boolean;
export function bytesToBase64(bytes: Uint8Array): string;
export function base64ToBytes(text: string): Uint8Array;

export interface Repo {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  canPush: boolean;
  description: string | null;
  /** When it was pushed to last (ms since 1970); `null`: GitHub did not say. */
  changedAt: number | null;
}

export interface TreeFile {
  path: string;
  /** The Git blob id. */
  sha: string;
  size: number;
}

export type BlobContent = { text: string } | { binary: true };

export interface Change {
  path: string;
  /** `added`, `modified`, `removed`, `renamed`, ... as GitHub names it. */
  status: string;
  sha: string | null;
  previous: string | null;
}

export type Addition = { path: string; bytes: Uint8Array } | { path: string; text: string };

export interface GitHubClient {
  viewer(): Promise<{ login: string; expiresAt: number | null }>;
  /** The repositories of `repoList()`. */
  repos(): Promise<Repo[]>;
  /** The one pushed to last first; `more`: the list ends at `MAX_REPO_PAGES`, GitHub may have others. */
  repoList(): Promise<{ repos: Repo[]; more: boolean }>;
  /** One repository by its name, also one that is not in the list. */
  repo(fullName: string): Promise<Repo>;
  head(fullName: string, branch: string): Promise<{ commit: string; tree: string }>;
  tree(fullName: string, treeSha: string, keep: (path: string) => boolean): Promise<TreeFile[]>;
  blobs(fullName: string, shas: readonly string[], batch?: number): Promise<Map<string, BlobContent>>;
  blobBytes(fullName: string, sha: string): Promise<Uint8Array>;
  changed(fullName: string, base: string, head: string): Promise<Change[] | null>;
  commit(
    fullName: string,
    branch: string,
    expectedHead: string,
    message: { headline: string; body?: string },
    changes: { additions?: readonly Addition[]; deletions?: readonly string[] },
  ): Promise<string>;
}

export function github(options: {
  token: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}): GitHubClient;
