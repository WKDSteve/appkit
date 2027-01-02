// A repository on GitHub as a phone page uses it without a server of its own: the token of the person, the repositories
// it opens, the files of a branch, what changed between two commits, and one commit written onto the branch.
//
// Only api.github.com is spoken to. It is the one host of GitHub that sends CORS headers to another page: the
// archives (codeload.github.com), the raw files of a private repository (raw.githubusercontent.com refuses the
// preflight with a token) and Git over HTTP do not, and neither does the sign-in (github.com/login/...), which is why
// the person makes a fine-grained token on a prefilled page (`tokenTemplateUrl`) instead of signing in here.
//
// What this module keeps to:
//   - The token goes in the Authorization header only: never in a URL, never in an error, never in what is returned.
//   - A commit is written only on top of the head that was read (`expectedHeadOid` of createCommitOnBranch): a branch
//     that moved meanwhile is the error `head-moved`, never a force. GitHub signs such a commit.
//   - `tree` returns only the paths the app keeps (its data classes): the others are not handed on.
//   - Every request has a time limit; "not reachable", "too slow", "token no longer valid", "rate limit until ..." and
//     "refused" are told apart, so the page can say which, never an empty view for a failure.

import { leavesRepo } from './code-ref.js';

/** The one host this module speaks to. */
export const API = 'https://api.github.com';
/** The time a request may take, unless the app gives another. */
export const TIMEOUT_MS = 20_000;
/** The blobs asked in one GraphQL request (the spike on the phone measures what the limit is). */
export const BLOB_BATCH = 100;
/** The pages of `GET /user/repos` read at most (100 each). */
export const MAX_REPO_PAGES = 10;
/** The files `compare` lists at most; with more, the app reads the tree again. */
export const COMPARE_LIMIT = 300;
/** The longest token name the template page takes. */
export const MAX_TOKEN_NAME = 40;
/** The days a token made on the template page lasts (a token of a phone lasts 90 days at most). */
export const TOKEN_DAYS = 90;

/** What went wrong, in words the page can act on; `kind` is one of the reasons below. */
export class GitHubError extends Error {
  /**
   * @param {'unreachable'|'timeout'|'unauthorized'|'forbidden'|'not-found'|'rate-limited'|'head-moved'|'too-big'|'refused'|'shape'} kind
   * @param {string} message
   * @param {{ status?: number, resetAt?: number }} [details]
   */
  constructor(kind, message, details = {}) {
    super(message);
    this.name = 'GitHubError';
    this.kind = kind;
    this.status = details.status;
    this.resetAt = details.resetAt;
  }
}

/**
 * The page on GitHub that makes a fine-grained token, filled in: a name, a description, 90 days, contents (read, or
 * read and write) and metadata read. The repository is chosen there (GitHub fills in no repository), and the resource
 * owner is left as it is (`target_name` only looks filled in, community discussion 188111).
 */
export function tokenTemplateUrl({ name, description = '', write }) {
  if (typeof name !== 'string' || name.trim() === '') throw new TypeError('a token needs a name');
  if ([...name].length > MAX_TOKEN_NAME) throw new RangeError(`a token name is at most ${MAX_TOKEN_NAME} characters`);
  const url = new URL('https://github.com/settings/personal-access-tokens/new');
  url.searchParams.set('name', name);
  if (description) url.searchParams.set('description', description);
  url.searchParams.set('expires_in', String(TOKEN_DAYS));
  url.searchParams.set('contents', write ? 'write' : 'read');
  url.searchParams.set('metadata', 'read');
  return url.href;
}

const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const OID = /^[0-9a-f]{40}$/;

/** `owner/name` split and checked, so nothing else reaches a URL or a query. */
export function splitRepo(fullName) {
  const parts = typeof fullName === 'string' ? fullName.split('/') : [];
  if (parts.length !== 2 || !parts.every((p) => NAME.test(p) && p !== '.' && p !== '..')) {
    throw new GitHubError('shape', 'not a repository name of the form owner/name');
  }
  return { owner: parts[0], name: parts[1] };
}

/** A branch name as Git allows it, kept to the plain part of it (no spaces, no `..`, no control characters). */
export function validBranch(branch) {
  return (
    typeof branch === 'string' &&
    /^[A-Za-z0-9._/-]{1,200}$/.test(branch) &&
    !branch.includes('..') &&
    !branch.startsWith('/') &&
    !branch.endsWith('/') &&
    !branch.endsWith('.lock')
  );
}

/** A path a commit may write: inside the repository, plain, not into `.git`. */
export function writablePath(path) {
  if (typeof path !== 'string' || path === '' || path.length > 4096) return false;
  if (leavesRepo(path) || path.includes('\\')) return false;
  const segments = path.split('/');
  return segments.every((s) => s !== '' && s !== '.' && s !== '..' && s.toLowerCase() !== '.git');
}

/** Bytes as base64, in chunks (a long string through `String.fromCharCode(...bytes)` overflows the stack). */
export function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Base64 (as GitHub sends a blob, with line breaks) as bytes. */
export function base64ToBytes(text) {
  const binary = atob(text.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** A repository as GitHub describes it, in the fields a page uses; `null` without a name. */
function repoOf(json) {
  if (typeof json?.full_name !== 'string') return null;
  const pushed = typeof json.pushed_at === 'string' ? Date.parse(json.pushed_at) : Number.NaN;
  return {
    fullName: json.full_name,
    private: json.private === true,
    defaultBranch: typeof json.default_branch === 'string' ? json.default_branch : 'main',
    canPush: json.permissions?.push === true,
    description: typeof json.description === 'string' && json.description !== '' ? json.description : null,
    changedAt: Number.isNaN(pushed) ? null : pushed,
  };
}

/**
 * A client for one token. `fetch` is the page's (injected, so the tests need no network); `timeoutMs` bounds each
 * request; `signal` lets the page stop all of them (the person left the view).
 */
export function github({ token, fetch: fetchFn = globalThis.fetch, timeoutMs = TIMEOUT_MS, signal } = {}) {
  if (typeof token !== 'string' || token.trim() === '' || /\s/.test(token.trim())) {
    throw new GitHubError('unauthorized', 'no token');
  }
  const secret = token.trim();

  async function send(method, path, body) {
    const deadline = AbortSignal.timeout(timeoutMs);
    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${secret}`,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetchFn(`${API}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
      });
    } catch (err) {
      if (err?.name === 'TimeoutError') throw new GitHubError('timeout', `GitHub did not answer within ${timeoutMs} ms`);
      if (err?.name === 'AbortError') throw err;
      throw new GitHubError('unreachable', 'GitHub is not reachable (no network?)');
    }
    if (response.ok) {
      try {
        return { json: await response.json(), headers: response.headers };
      } catch {
        throw new GitHubError('shape', 'GitHub answered with something that is not JSON', { status: response.status });
      }
    }
    throw await failure(response, secret);
  }

  async function graphql(query, variables) {
    const { json } = await send('POST', '/graphql', { query, variables });
    if (Array.isArray(json?.errors) && json.errors.length > 0) {
      const first = json.errors[0] ?? {};
      if (first.type === 'STALE_DATA' || /expected branch to point to/i.test(String(first.message ?? ''))) {
        throw new GitHubError('head-moved', 'the branch moved since it was read: fetch first');
      }
      if (first.type === 'RATE_LIMITED') throw new GitHubError('rate-limited', 'GitHub rate limit reached');
      if (first.type === 'NOT_FOUND') throw new GitHubError('not-found', 'not found, or the token does not open it');
      if (first.type === 'FORBIDDEN') throw new GitHubError('forbidden', 'the token may not do this');
      throw new GitHubError('refused', `GitHub refused: ${clip(String(first.message ?? '').split(secret).join('[token]'))}`);
    }
    if (!isObject(json?.data)) throw new GitHubError('shape', 'GitHub answered without data');
    return json.data;
  }

  const client = {
    /** Who the token is, and until when it lasts (`expiresAt`, ms since 1970; `null`: GitHub did not say). */
    async viewer() {
      const { json, headers } = await send('GET', '/user');
      if (typeof json?.login !== 'string') throw new GitHubError('shape', 'no login in the answer');
      return { login: json.login, expiresAt: expiry(headers.get('github-authentication-token-expiration')) };
    },

    /** The repositories of `repoList()` without the word whether there are more. */
    async repos() {
      return (await client.repoList()).repos;
    },

    /**
     * The repositories the token opens (a fine-grained token: only the ones chosen for it), the one pushed to last
     * first. `more`: the list ends at `MAX_REPO_PAGES`, GitHub may have others.
     */
    async repoList() {
      // By name: a push between two pages moves a repository to the other one, and it would come twice.
      const out = new Map();
      for (let page = 1; page <= MAX_REPO_PAGES; page += 1) {
        const { json } = await send('GET', `/user/repos?per_page=100&sort=pushed&page=${page}`);
        if (!Array.isArray(json)) throw new GitHubError('shape', 'the list of repositories is not a list');
        for (const entry of json) {
          const repo = repoOf(entry);
          if (repo && !out.has(repo.fullName)) out.set(repo.fullName, repo);
        }
        if (json.length < 100) return { repos: [...out.values()], more: false };
      }
      return { repos: [...out.values()], more: true };
    },

    /** One repository by its name, also one that is not in the list (a public one); `not-found`: none the token may see. */
    async repo(fullName) {
      const { owner, name } = splitRepo(fullName);
      const { json } = await send('GET', `/repos/${owner}/${name}`);
      const repo = repoOf(json);
      if (!repo) throw new GitHubError('shape', 'no repository in the answer');
      return repo;
    },

    /** The commit a branch points to now, and its tree. */
    async head(fullName, branch) {
      const { owner, name } = splitRepo(fullName);
      if (!validBranch(branch)) throw new GitHubError('shape', 'not a branch name');
      const { json } = await send('GET', `/repos/${owner}/${name}/branches/${encodeURIComponent(branch)}`);
      const commit = json?.commit?.sha;
      const tree = json?.commit?.commit?.tree?.sha;
      if (!OID.test(commit ?? '') || !OID.test(tree ?? '')) throw new GitHubError('shape', 'no commit in the answer');
      return { commit, tree };
    },

    /**
     * The files of a tree (recursive) that `keep(path)` lets through, with their blob ids and sizes. A path not kept is
     * not returned, and neither is a symbolic link or a submodule. A tree GitHub cut short is `too-big`: a part is
     * never taken for the whole.
     */
    async tree(fullName, treeSha, keep) {
      const { owner, name } = splitRepo(fullName);
      if (!OID.test(treeSha)) throw new GitHubError('shape', 'not a tree id');
      const { json } = await send('GET', `/repos/${owner}/${name}/git/trees/${treeSha}?recursive=1`);
      if (json?.truncated === true) throw new GitHubError('too-big', 'the tree is too big for one answer of GitHub');
      if (!Array.isArray(json?.tree)) throw new GitHubError('shape', 'no tree in the answer');
      const files = [];
      for (const entry of json.tree) {
        if (entry?.type !== 'blob' || typeof entry.path !== 'string' || !OID.test(entry.sha ?? '')) continue;
        // A symbolic link (mode 120000) would become a plain file on the phone, and a commit would write it as one.
        if (entry.mode === '120000') continue;
        if (!writablePath(entry.path) || !keep(entry.path)) continue;
        files.push({ path: entry.path, sha: entry.sha, size: Number(entry.size) || 0 });
      }
      return files;
    },

    /**
     * The contents of blobs, `BLOB_BATCH` in one GraphQL request: a map from blob id to `{ text }` for a text blob that
     * came whole and `{ binary: true }` for one GitHub does not give whole as text, binary or cut short (read it with
     * `blobBytes`). A blob GitHub does not know
     * is missing from the map.
     */
    async blobs(fullName, shas, batch = BLOB_BATCH) {
      const { owner, name } = splitRepo(fullName);
      const unique = [...new Set(shas)];
      for (const sha of unique) if (!OID.test(sha)) throw new GitHubError('shape', 'not a blob id');
      const out = new Map();
      for (let i = 0; i < unique.length; i += batch) {
        const part = unique.slice(i, i + batch);
        const args = part.map((_, k) => `$o${k}: GitObjectID!`).join(', ');
        const fields = part.map((_, k) => `b${k}: object(oid: $o${k}) { ... on Blob { text isBinary isTruncated } }`).join(' ');
        const variables = { owner, name };
        part.forEach((sha, k) => {
          variables[`o${k}`] = sha;
        });
        const data = await graphql(
          `query($owner: String!, $name: String!, ${args}) { repository(owner: $owner, name: $name) { ${fields} } }`,
          variables,
        );
        const repo = data.repository;
        if (!isObject(repo)) throw new GitHubError('not-found', 'not found, or the token does not open it');
        part.forEach((sha, k) => {
          const blob = repo[`b${k}`];
          if (!isObject(blob)) return;
          // GitHub cuts the text of a large blob short (`isTruncated`): such a text is never handed on as the file.
          if (blob.isBinary === true || blob.isTruncated !== false || typeof blob.text !== 'string') {
            out.set(sha, { binary: true });
          }
          else out.set(sha, { text: blob.text });
        });
      }
      return out;
    },

    /** The bytes of one blob (for a binary file). */
    async blobBytes(fullName, sha) {
      const { owner, name } = splitRepo(fullName);
      if (!OID.test(sha)) throw new GitHubError('shape', 'not a blob id');
      const { json } = await send('GET', `/repos/${owner}/${name}/git/blobs/${sha}`);
      if (json?.encoding !== 'base64' || typeof json.content !== 'string') throw new GitHubError('shape', 'no content');
      return base64ToBytes(json.content);
    },

    /**
     * What changed from `base` to `head` (commit ids): `[{ path, status, sha, previous }]`, or `null` when GitHub lists
     * too many files to be sure the list is whole (then the app reads the tree again).
     */
    async changed(fullName, base, head) {
      const { owner, name } = splitRepo(fullName);
      if (!OID.test(base) || !OID.test(head)) throw new GitHubError('shape', 'not a commit id');
      if (base === head) return [];
      const { json } = await send('GET', `/repos/${owner}/${name}/compare/${base}...${head}?per_page=${COMPARE_LIMIT}`);
      if (!Array.isArray(json?.files)) throw new GitHubError('shape', 'no files in the answer');
      if (json.status === 'diverged' || json.status === 'behind') return null;
      if (json.files.length >= COMPARE_LIMIT) return null;
      return json.files
        .filter((f) => typeof f?.filename === 'string')
        .map((f) => ({
          path: f.filename,
          status: String(f.status),
          sha: OID.test(f.sha ?? '') ? f.sha : null,
          previous: typeof f.previous_filename === 'string' ? f.previous_filename : null,
        }));
    },

    /**
     * One commit onto `branch`, only if it still points to `expectedHead`: `additions` as `{ path, bytes }` or
     * `{ path, text }`, `deletions` as paths. Returns the new commit id. A branch that moved is `head-moved`.
     */
    async commit(fullName, branch, expectedHead, message, { additions = [], deletions = [] }) {
      const { owner, name } = splitRepo(fullName);
      if (!validBranch(branch)) throw new GitHubError('shape', 'not a branch name');
      if (!OID.test(expectedHead)) throw new GitHubError('shape', 'not a commit id');
      const headline = typeof message?.headline === 'string' ? message.headline.trim() : '';
      if (headline === '' || headline.includes('\n')) throw new GitHubError('shape', 'a commit needs a one-line headline');
      if (additions.length === 0 && deletions.length === 0) throw new GitHubError('shape', 'nothing to commit');
      const seen = new Set();
      for (const path of [...additions.map((a) => a.path), ...deletions]) {
        if (!writablePath(path)) throw new GitHubError('shape', 'a path that a commit may not write');
        if (seen.has(path)) throw new GitHubError('shape', 'a path named twice');
        seen.add(path);
      }
      const encoder = new TextEncoder();
      const input = {
        branch: { repositoryNameWithOwner: `${owner}/${name}`, branchName: branch },
        expectedHeadOid: expectedHead,
        message: message.body ? { headline, body: String(message.body) } : { headline },
        fileChanges: {
          additions: additions.map((a) => ({
            path: a.path,
            contents: bytesToBase64(a.bytes instanceof Uint8Array ? a.bytes : encoder.encode(String(a.text ?? ''))),
          })),
          deletions: deletions.map((path) => ({ path })),
        },
      };
      const data = await graphql(
        'mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }',
        { input },
      );
      const oid = data?.createCommitOnBranch?.commit?.oid;
      if (!OID.test(oid ?? '')) throw new GitHubError('shape', 'no commit id in the answer');
      return oid;
    },
  };
  return client;
}

/** The error of a response that is not ok; reads the body only for GitHub's message, clipped. */
async function failure(response, secret) {
  const status = response.status;
  const headers = response.headers;
  let message = '';
  try {
    const body = await response.json();
    if (typeof body?.message === 'string') message = clip(body.message.split(secret).join('[token]'));
  } catch {
    // not JSON: the status says enough
  }
  const remaining = headers.get('x-ratelimit-remaining');
  const retryAfter = Number(headers.get('retry-after'));
  if ((status === 403 || status === 429) && (remaining === '0' || (Number.isFinite(retryAfter) && retryAfter > 0))) {
    const reset = Number(headers.get('x-ratelimit-reset'));
    const resetAt = Number.isFinite(reset) && reset > 0 ? reset * 1000 : Date.now() + (retryAfter > 0 ? retryAfter * 1000 : 60_000);
    return new GitHubError('rate-limited', 'GitHub rate limit reached', { status, resetAt });
  }
  if (status === 401) return new GitHubError('unauthorized', 'the token is not valid (any more)', { status });
  if (status === 403) return new GitHubError('forbidden', `the token may not do this${message ? `: ${message}` : ''}`, { status });
  if (status === 404) return new GitHubError('not-found', 'not found, or the token does not open it', { status });
  if (status === 409 || status === 422) return new GitHubError('refused', `GitHub refused${message ? `: ${message}` : ''}`, { status });
  return new GitHubError('refused', `GitHub answered ${status}${message ? `: ${message}` : ''}`, { status });
}

function expiry(value) {
  if (!value) return null;
  // `2026-03-15 12:00:00 UTC` or `2026-03-15 12:00:00 +0100`
  const iso = value
    .trim()
    .replace(/ UTC$/, 'Z')
    .replace(/ ([+-]\d\d)(\d\d)$/, '$1:$2')
    .replace(' ', 'T');
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function clip(text) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > 200 ? `${s.slice(0, 200)}…` : s;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
