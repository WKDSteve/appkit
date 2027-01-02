// The part of the storage tab (`RepoPanel.svelte`) that needs no page: what the copy is of, in words; what went wrong,
// as one state with its next step; when a token runs out. The panel works with what a phone app hands it: the state of
// its working copy (appkit-web/working-copy) and the actions that drive it with appkit-web/github. The types here are
// the shapes the panel reads, so that appkit-ui does not depend on appkit-web.

import { githubPhoneLabels, type GithubPage, type GithubPickerLabels } from './github';

/** What the copy is of: a branch of a repository on GitHub, or a folder that lives only on the phone. */
export type RepoSource = { kind: 'github'; repo: string; branch: string } | { kind: 'folder'; name: string };

/** The state of the working copy, as `info()` of appkit-web/working-copy gives it. */
export interface RepoInfo {
  source: RepoSource;
  /** When it was read from its source last (ms since 1970). */
  readAt: number | null;
  /** The paths with an open conflict. */
  conflicts: readonly string[];
}

/** A change the phone made, as `status()` gives it. */
export interface RepoChange {
  path: string;
  kind: 'added' | 'modified' | 'deleted';
}

/** Who the token is and when it runs out (`viewer()` of appkit-web/github). */
export interface RepoToken {
  login: string;
  /** ms since 1970; `null`: GitHub did not say (a token without an end). */
  expiresAt: number | null;
}

/** The two sides of a change: the version read (`base()` of the copy) and the phone's (`read()`); `null`: no file. */
export interface RepoVersions {
  before: Uint8Array | null;
  after: Uint8Array | null;
}

/** What the panel asks the app to do. Each may reject with a GitHubError or a WorkingCopyError (by its `kind`). */
export interface RepoActions {
  /** Pick a folder and load it (without it, no folder button). */
  pickFolder?: () => Promise<void>;
  /** Keep the token (encrypted, the app's business); resolves with who it is and when it runs out. */
  saveToken: (token: string) => Promise<RepoToken>;
  /** A client of appkit-web/github for the kept token, its requests ended by the signal; `null` without a token. */
  github: GithubPage['client'];
  /** Load a branch of a repository. */
  load: (repo: string, branch: string) => Promise<void>;
  /** Get what changed on GitHub. */
  pull: () => Promise<{ taken: readonly string[]; conflicts: readonly string[] }>;
  /** Commit and push the changes; resolves with the new commit id. */
  commit: (message: string) => Promise<string>;
  /** Settle one conflict. */
  resolve: (path: string, choice: 'mine' | 'theirs') => Promise<void>;
  /** Write the copy to a folder the person picks (without it, no export button). */
  exportFolder?: () => Promise<void>;
  /** Delete the copy and the token. */
  forget: () => Promise<void>;
  /** The two sides of a changed file (without it, a change cannot be opened). */
  versions?: (path: string) => Promise<RepoVersions>;
}

/** What went wrong, as the panel shows it: one state, each with its own next step. */
export type RepoProblem =
  | { kind: 'offline' }
  | { kind: 'rate-limited'; resetAt: number | null }
  | { kind: 'token-expired' }
  | { kind: 'token-forbidden' }
  | { kind: 'head-moved' }
  | { kind: 'conflicts' }
  | { kind: 'full' }
  | { kind: 'not-found' }
  | { kind: 'failed'; message: string };

/** The next step a problem offers: run the last action again, make a new token, get GitHub's state, or none. */
export type RepoNextStep = 'retry' | 'renew' | 'pull' | null;

/** The problem of an error an action rejected with, by its `kind` (GitHubError, WorkingCopyError); else `failed`. */
export function repoProblem(error: unknown): RepoProblem {
  const kind = typeof error === 'object' && error !== null ? (error as { kind?: unknown }).kind : undefined;
  switch (kind) {
    case 'unreachable':
    case 'timeout':
      return { kind: 'offline' };
    case 'rate-limited': {
      const resetAt = (error as { resetAt?: unknown }).resetAt;
      return { kind: 'rate-limited', resetAt: typeof resetAt === 'number' && Number.isFinite(resetAt) ? resetAt : null };
    }
    case 'unauthorized':
      return { kind: 'token-expired' };
    case 'forbidden':
      return { kind: 'token-forbidden' };
    case 'head-moved':
      return { kind: 'head-moved' };
    case 'conflicts':
      return { kind: 'conflicts' };
    case 'full':
      return { kind: 'full' };
    case 'not-found':
      return { kind: 'not-found' };
    default: {
      // A browser without a network says so with a TypeError of fetch; the page is offline as far as the person goes.
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return { kind: 'offline' };
      const message = error instanceof Error ? error.message : String(error);
      return { kind: 'failed', message };
    }
  }
}

/** The next step of a problem. */
export function problemStep(problem: RepoProblem): RepoNextStep {
  switch (problem.kind) {
    case 'offline':
    case 'failed':
      return 'retry';
    case 'token-expired':
    case 'token-forbidden':
      return 'renew';
    case 'head-moved':
      return 'pull';
    default:
      return null;
  }
}

/** Whole days until the token runs out (0 on its last day, negative once it ran out); `null` for a token without an end. */
export function tokenDaysLeft(token: RepoToken, now: number): number | null {
  if (token.expiresAt === null) return null;
  return Math.floor((token.expiresAt - now) / 86_400_000);
}

/** A token runs out soon: in a week or less. */
export const TOKEN_SOON_DAYS = 7;

/** The words of the panel, from the app's dictionary (`kit.repo.*` of `kitTexts`). Holes `{x}` are filled by the panel. */
export interface RepoPanelLabels {
  title: string;
  sourceGithub: string;
  sourceFolder: string;
  readAt: string;
  setupIntro: string;
  pickFolder: string;
  fromGithub: string;
  signIn: string;
  signInHint: string;
  token: string;
  tokenWhere: string;
  revoke: string;
  showToken: string;
  saveToken: string;
  tokenOf: string;
  tokenEnds: string;
  tokenEndsSoon: string;
  tokenEnded: string;
  tokenNoEnd: string;
  renew: string;
  repo: string;
  branch: string;
  load: string;
  readOnly: string;
  changes: string;
  noChanges: string;
  added: string;
  modified: string;
  deleted: string;
  diffOf: string;
  diffAdded: string;
  diffRemoved: string;
  diffSkipped: string;
  diffMore: string;
  diffLoading: string;
  diffOffline: string;
  diffBinary: string;
  diffEndings: string;
  diffEmpty: string;
  message: string;
  send: string;
  sent: string;
  pull: string;
  pulled: string;
  upToDate: string;
  conflicts: string;
  conflictsIntro: string;
  keepMine: string;
  keepTheirs: string;
  exportFolder: string;
  exported: string;
  forget: string;
  forgetTitle: string;
  forgetBody: string;
  forgetBodyFolder: string;
  forgetUnsent: string;
  forgetConfirm: string;
  cancel: string;
  busy: string;
  retry: string;
  offline: string;
  rateLimited: string;
  rateLimitedLater: string;
  tokenExpired: string;
  tokenForbidden: string;
  headMoved: string;
  mustSettle: string;
  full: string;
  notFound: string;
  failed: string;
  /** The words of the window that lists the repositories (`GithubPicker`). */
  picker: GithubPickerLabels;
}

/** The labels of the panel from a lookup of the kit's keys (`(key) => lookup(dictionary, key)`). */
export function repoPanelLabels(t: (key: string) => string): RepoPanelLabels {
  const k = (name: string): string => t(`kit.repo.${name}`);
  return {
    title: k('title'),
    sourceGithub: k('source_github'),
    sourceFolder: k('source_folder'),
    readAt: k('read_at'),
    setupIntro: k('setup_intro'),
    pickFolder: k('pick_folder'),
    fromGithub: k('from_github'),
    signIn: k('sign_in'),
    signInHint: k('hint.sign_in'),
    token: k('token'),
    tokenWhere: k('token_where'),
    revoke: k('revoke'),
    showToken: k('show_token'),
    saveToken: k('save_token'),
    tokenOf: k('token_of'),
    tokenEnds: k('token_ends'),
    tokenEndsSoon: k('token_ends_soon'),
    tokenEnded: k('token_ended'),
    tokenNoEnd: k('token_no_end'),
    renew: k('renew'),
    repo: k('repo'),
    branch: k('branch'),
    load: k('load'),
    readOnly: k('read_only'),
    changes: k('changes'),
    noChanges: k('no_changes'),
    added: k('added'),
    modified: k('modified'),
    deleted: k('deleted'),
    diffOf: k('diff_of'),
    diffAdded: k('diff_added'),
    diffRemoved: k('diff_removed'),
    diffSkipped: k('diff_skipped'),
    diffMore: k('diff_more'),
    diffLoading: k('diff_loading'),
    diffOffline: k('diff_offline'),
    diffBinary: k('diff_binary'),
    diffEndings: k('diff_endings'),
    diffEmpty: k('diff_empty'),
    message: k('message'),
    send: k('send'),
    sent: k('sent'),
    pull: k('pull'),
    pulled: k('pulled'),
    upToDate: k('up_to_date'),
    conflicts: k('conflicts'),
    conflictsIntro: k('conflicts_intro'),
    keepMine: k('keep_mine'),
    keepTheirs: k('keep_theirs'),
    exportFolder: k('export_folder'),
    exported: k('exported'),
    forget: k('forget'),
    forgetTitle: k('forget_title'),
    forgetBody: k('forget_body'),
    forgetBodyFolder: k('forget_body_folder'),
    forgetUnsent: k('forget_unsent'),
    forgetConfirm: k('forget_confirm'),
    cancel: k('cancel'),
    busy: k('busy'),
    retry: k('retry'),
    offline: k('offline'),
    rateLimited: k('rate_limited'),
    rateLimitedLater: k('rate_limited_later'),
    tokenExpired: k('token_expired'),
    tokenForbidden: k('token_forbidden'),
    headMoved: k('head_moved'),
    mustSettle: k('must_settle'),
    full: k('full'),
    notFound: k('not_found'),
    failed: k('failed'),
    picker: githubPhoneLabels(t),
  };
}

/** Where a person revokes a fine-grained token on GitHub. */
export const REVOKE_URL = 'https://github.com/settings/personal-access-tokens';
