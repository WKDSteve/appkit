// The GitHub transport of a phone page, against a GitHub in memory: what is asked, with which header, and how each
// answer of GitHub becomes a result or an error the page can name. No network.
//
//   node --test test/github.test.mjs        (from web-kit/)

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  API,
  base64ToBytes,
  bytesToBase64,
  github,
  MAX_REPO_PAGES,
  GitHubError,
  splitRepo,
  tokenTemplateUrl,
  validBranch,
  writablePath,
} from '../src/github.js';

const TOKEN = 'github_pat_11AAAAAAA0secretsecretsecret';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

/** A GitHub in memory: `routes` maps `METHOD path` (or a function of the request) to an answer. */
function fakeGitHub(routes) {
  const calls = [];
  const fetch = async (url, init) => {
    const u = new URL(url);
    const call = { url, path: `${u.pathname}${u.search}`, init, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const key = `${init.method} ${u.pathname}${u.search}`;
    let route = routes[key] ?? routes[`${init.method} ${u.pathname}`];
    if (typeof route === 'function') route = route(call);
    if (!route) return answer(404, { message: `no route ${key}` });
    if (route instanceof Error) throw route;
    return answer(route.status ?? 200, route.json, route.headers);
  };
  return { fetch, calls };
}

function answer(status, json, headers = {}) {
  return new Response(json === undefined ? '' : JSON.stringify(json), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const client = (routes, extra = {}) => {
  const gh = fakeGitHub(routes);
  return { gh, api: github({ token: TOKEN, fetch: gh.fetch, ...extra }) };
};

test('the token goes in the Authorization header only, never in a URL, and no cookies go along', async () => {
  const { gh, api } = client({ 'GET /user': { json: { login: 'me' } } });
  await api.viewer();
  const [call] = gh.calls;
  assert.ok(call.url.startsWith(`${API}/`), 'only api.github.com');
  assert.ok(!call.url.includes(TOKEN));
  assert.equal(call.init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(call.init.credentials, 'omit');
  assert.equal(call.init.referrerPolicy, 'no-referrer');
  assert.ok(call.init.signal instanceof AbortSignal, 'every request has a time limit');
});

test('no token, or one with a space inside, is refused before anything is sent', () => {
  for (const token of ['', '   ', 'a b', undefined]) {
    assert.throws(() => github({ token, fetch: async () => assert.fail('sent') }), (e) => e.kind === 'unauthorized');
  }
});

test('the template page of a token: name, 90 days, contents write or read, metadata read, no owner', () => {
  const write = new URL(tokenTemplateUrl({ name: 'tasks-mobile fairphone', description: 'phone', write: true }));
  assert.equal(write.origin + write.pathname, 'https://github.com/settings/personal-access-tokens/new');
  assert.equal(write.searchParams.get('name'), 'tasks-mobile fairphone');
  assert.equal(write.searchParams.get('expires_in'), '90');
  assert.equal(write.searchParams.get('contents'), 'write');
  assert.equal(write.searchParams.get('metadata'), 'read');
  assert.equal(write.searchParams.get('target_name'), null, 'target_name only looks filled in on GitHub');
  const read = new URL(tokenTemplateUrl({ name: 'testing', write: false }));
  assert.equal(read.searchParams.get('contents'), 'read');
  assert.throws(() => tokenTemplateUrl({ name: 'x'.repeat(41), write: true }), RangeError);
  assert.throws(() => tokenTemplateUrl({ name: ' ', write: true }), TypeError);
});

test('the viewer and the end of the token, in both forms GitHub writes it', async () => {
  for (const [header, iso] of [
    ['2027-03-15 12:00:00 UTC', '2027-03-15T12:00:00Z'],
    ['2027-03-15 13:00:00 +0100', '2027-03-15T12:00:00Z'],
  ]) {
    const { api } = client({
      'GET /user': { json: { login: 'me' }, headers: { 'github-authentication-token-expiration': header } },
    });
    assert.deepEqual(await api.viewer(), { login: 'me', expiresAt: Date.parse(iso) });
  }
  const { api } = client({ 'GET /user': { json: { login: 'me' } } });
  assert.equal((await api.viewer()).expiresAt, null, 'not said is null, not a guess');
});

test('the repositories of the token, page by page until a short page', async () => {
  const page = (n, count) => ({
    json: Array.from({ length: count }, (_, i) => ({
      full_name: `o/r${n}-${i}`,
      private: true,
      default_branch: 'main',
      permissions: { push: i === 0 },
      description: i === 0 ? 'my tasks' : '',
      pushed_at: i === 0 ? '2027-01-01T00:00:00Z' : null,
    })),
  });
  const { gh, api } = client({
    'GET /user/repos?per_page=100&sort=pushed&page=1': page(1, 100),
    'GET /user/repos?per_page=100&sort=pushed&page=2': page(2, 3),
  });
  const repos = await api.repos();
  assert.equal(repos.length, 103);
  const first = { fullName: 'o/r1-0', private: true, defaultBranch: 'main', canPush: true };
  assert.deepEqual(repos[0], { ...first, description: 'my tasks', changedAt: Date.UTC(2027, 0, 1) });
  assert.deepEqual([repos[1].description, repos[1].changedAt], [null, null]);
  assert.equal(gh.calls.length, 2);
  assert.equal((await api.repoList()).more, false);
});

test('a list that ends at the last page asked says that there may be more', async () => {
  const { gh, api } = client({
    'GET /user/repos': ({ path }) => ({
      json: Array.from({ length: 100 }, (_, i) => ({ full_name: `o/r${path.split('page=').at(-1)}-${i}` })),
    }),
  });
  const { repos, more } = await api.repoList();
  assert.equal(gh.calls.length, MAX_REPO_PAGES);
  assert.deepEqual([repos.length, more], [MAX_REPO_PAGES * 100, true]);
});

test('a repository that moved to the next page while the list was read comes once', async () => {
  const page = (names) => ({ json: names.map((full_name) => ({ full_name })) });
  const hundred = Array.from({ length: 100 }, (_, i) => `o/r${i}`);
  const { api } = client({
    'GET /user/repos?per_page=100&sort=pushed&page=1': page(hundred),
    'GET /user/repos?per_page=100&sort=pushed&page=2': page(['o/r99', 'o/last']),
  });
  const names = (await api.repos()).map((r) => r.fullName);
  assert.deepEqual(names, [...hundred, 'o/last']);
});

test('one repository by its name; a name that is none is refused before anything is sent', async () => {
  const { gh, api } = client({ 'GET /repos/o/r': { json: { full_name: 'o/r', default_branch: 'trunk' } } });
  const repo = await api.repo('o/r');
  assert.deepEqual([repo.fullName, repo.defaultBranch, repo.canPush], ['o/r', 'trunk', false]);
  await assert.rejects(api.repo('o/none'), (e) => e.kind === 'not-found');
  assert.equal(gh.calls.length, 2);
  await assert.rejects(api.repo('o/../user'));
  assert.equal(gh.calls.length, 2);
});

test('the head of a branch: its commit and its tree', async () => {
  const { api } = client({
    'GET /repos/o/r/branches/main': { json: { commit: { sha: A, commit: { tree: { sha: B } } } } },
  });
  assert.deepEqual(await api.head('o/r', 'main'), { commit: A, tree: B });
  await assert.rejects(api.head('o/r', 'main..x'), (e) => e.kind === 'shape');
});

test('the tree gives only the paths the app keeps, and none that leave the repository', async () => {
  const { api } = client({
    [`GET /repos/o/r/git/trees/${B}?recursive=1`]: {
      json: {
        truncated: false,
        tree: [
          { path: 'work/ROADMAP/tasks/a.md', type: 'blob', sha: A, size: 10 },
          { path: 'secret/ROADMAP/tasks/b.md', type: 'blob', sha: C, size: 20 },
          { path: 'work/ROADMAP', type: 'tree', sha: C },
          { path: '../outside.md', type: 'blob', sha: C, size: 1 },
          { path: '.git/config', type: 'blob', sha: C, size: 1 },
          { path: 'work/link.md', type: 'blob', mode: '120000', sha: C, size: 9 },
          { path: 'work/sub', type: 'commit', sha: C },
        ],
      },
    },
  });
  const files = await api.tree('o/r', B, (path) => path.startsWith('work/'));
  assert.deepEqual(files, [{ path: 'work/ROADMAP/tasks/a.md', sha: A, size: 10 }]);
  const all = await api.tree('o/r', B, () => true);
  assert.deepEqual(
    all.map((f) => f.path),
    ['work/ROADMAP/tasks/a.md', 'secret/ROADMAP/tasks/b.md'],
    'a path that leaves the repository or goes into .git, a link and a submodule are dropped even when the app keeps everything',
  );
});

test('a tree GitHub cut short is too big, never taken for the whole', async () => {
  const { api } = client({ [`GET /repos/o/r/git/trees/${B}?recursive=1`]: { json: { truncated: true, tree: [] } } });
  await assert.rejects(api.tree('o/r', B, () => true), (e) => e.kind === 'too-big');
});

test('blobs go in batches over GraphQL, the ids as variables, binary ones marked', async () => {
  const shas = Array.from({ length: 5 }, (_, i) => String(i).repeat(40));
  const { gh, api } = client({
    'POST /graphql': (call) => {
      const repo = {};
      Object.entries(call.body.variables).forEach(([key, sha]) => {
        if (!key.startsWith('o')) return;
        repo[`b${key.slice(1)}`] =
          sha === shas[1]
            ? { isBinary: true, isTruncated: false, text: null }
            : sha === shas[2]
              ? { isBinary: false, isTruncated: true, text: 'cut sh' }
              : { isBinary: false, isTruncated: false, text: `t${sha[0]}` };
      });
      return { json: { data: { repository: repo } } };
    },
  });
  const blobs = await api.blobs('o/r', [...shas, shas[0]], 2);
  assert.equal(gh.calls.length, 3, 'five blobs in batches of two; the repeated one is asked once');
  assert.deepEqual(blobs.get(shas[0]), { text: 't0' });
  assert.deepEqual(blobs.get(shas[1]), { binary: true });
  assert.deepEqual(blobs.get(shas[2]), { binary: true }, 'a text GitHub cut short is never handed on as the file');
  assert.equal(blobs.size, 5);
  const first = gh.calls[0].body;
  assert.deepEqual(first.variables, { owner: 'o', name: 'r', o0: shas[0], o1: shas[1] });
  assert.ok(!first.query.includes(shas[0]), 'no id is written into the query itself');
  await assert.rejects(api.blobs('o/r', ['nothex']), (e) => e.kind === 'shape');
});

test('a binary blob as bytes', async () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 255]);
  const { api } = client({
    [`GET /repos/o/r/git/blobs/${A}`]: { json: { encoding: 'base64', content: `${bytesToBase64(bytes)}\n` } },
  });
  assert.deepEqual([...(await api.blobBytes('o/r', A))], [...bytes]);
});

test('what changed between two commits; too many files or a diverged branch say: read the tree', async () => {
  const files = [{ filename: 'a.md', status: 'modified', sha: A }, { filename: 'b.md', status: 'renamed', sha: B, previous_filename: 'old.md' }];
  const { gh, api } = client({
    [`GET /repos/o/r/compare/${A}...${B}?per_page=300`]: { json: { status: 'ahead', files } },
    [`GET /repos/o/r/compare/${B}...${C}?per_page=300`]: { json: { status: 'ahead', files: Array(300).fill(files[0]) } },
    [`GET /repos/o/r/compare/${C}...${A}?per_page=300`]: { json: { status: 'diverged', files } },
  });
  assert.deepEqual(await api.changed('o/r', A, B), [
    { path: 'a.md', status: 'modified', sha: A, previous: null },
    { path: 'b.md', status: 'renamed', sha: B, previous: 'old.md' },
  ]);
  assert.equal(await api.changed('o/r', B, C), null);
  assert.equal(await api.changed('o/r', C, A), null);
  const before = gh.calls.length;
  assert.deepEqual(await api.changed('o/r', A, A), []);
  assert.equal(gh.calls.length, before, 'the same commit is asked nothing');
});

test('a commit is one createCommitOnBranch on top of the head that was read', async () => {
  const { gh, api } = client({
    'POST /graphql': { json: { data: { createCommitOnBranch: { commit: { oid: C } } } } },
  });
  const oid = await api.commit('o/r', 'main', A, { headline: 'tasks(work): new task', body: 'from the phone' }, {
    additions: [{ path: 'work/ROADMAP/tasks/x.md', text: 'ä\n' }, { path: 'work/img.png', bytes: new Uint8Array([137, 80]) }],
    deletions: ['work/ROADMAP/tasks/old.md'],
  });
  assert.equal(oid, C);
  const { input } = gh.calls[0].body.variables;
  assert.equal(input.expectedHeadOid, A);
  assert.deepEqual(input.branch, { repositoryNameWithOwner: 'o/r', branchName: 'main' });
  assert.deepEqual(input.message, { headline: 'tasks(work): new task', body: 'from the phone' });
  assert.equal(new TextDecoder().decode(base64ToBytes(input.fileChanges.additions[0].contents)), 'ä\n');
  assert.deepEqual([...base64ToBytes(input.fileChanges.additions[1].contents)], [137, 80]);
  assert.deepEqual(input.fileChanges.deletions, [{ path: 'work/ROADMAP/tasks/old.md' }]);
  assert.ok(!JSON.stringify(gh.calls[0].body).includes('force'), 'never a force');
});

test('a branch that moved since it was read is head-moved, in both forms GitHub says it', async () => {
  for (const error of [
    { type: 'STALE_DATA', message: 'x' },
    { message: 'Expected branch to point to "aaa" but it did not. Pull and try again.' },
  ]) {
    const { api } = client({ 'POST /graphql': { json: { data: null, errors: [error] } } });
    await assert.rejects(
      api.commit('o/r', 'main', A, { headline: 'h' }, { additions: [{ path: 'a.md', text: 'x' }] }),
      (e) => e instanceof GitHubError && e.kind === 'head-moved',
    );
  }
});

test('a commit that would write outside the repository, twice, or nothing, is refused before anything is sent', async () => {
  const { gh, api } = client({});
  const bad = [
    [{ additions: [{ path: '../x', text: '' }] }, 'leaves'],
    [{ additions: [{ path: '.git/hooks/pre-commit', text: '' }] }, 'git'],
    [{ additions: [{ path: 'a\\b', text: '' }] }, 'backslash'],
    [{ additions: [{ path: 'a.md', text: '' }], deletions: ['a.md'] }, 'twice'],
    [{}, 'nothing'],
  ];
  for (const [changes, why] of bad) {
    await assert.rejects(api.commit('o/r', 'main', A, { headline: 'h' }, changes), (e) => e.kind === 'shape', why);
  }
  await assert.rejects(api.commit('o/r', 'main', A, { headline: 'two\nlines' }, { deletions: ['a'] }), (e) => e.kind === 'shape');
  await assert.rejects(api.commit('o/r', 'ma in', A, { headline: 'h' }, { deletions: ['a'] }), (e) => e.kind === 'shape');
  assert.equal(gh.calls.length, 0);
});

test('each kind of failure is told apart, with the time a rate limit ends', async () => {
  const reset = 2_000_000_000;
  const cases = [
    [{ status: 401, json: { message: 'Bad credentials' } }, 'unauthorized'],
    [{ status: 403, json: { message: 'Resource not accessible by personal access token' } }, 'forbidden'],
    [{ status: 403, json: { message: 'API rate limit exceeded' }, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } }, 'rate-limited'],
    [{ status: 429, json: {}, headers: { 'retry-after': '30' } }, 'rate-limited'],
    [{ status: 404, json: { message: 'Not Found' } }, 'not-found'],
    [{ status: 422, json: { message: 'nope' } }, 'refused'],
    [{ status: 502 }, 'refused'],
    [new TypeError('Failed to fetch'), 'unreachable'],
    [Object.assign(new DOMException('late', 'TimeoutError')), 'timeout'],
  ];
  for (const [route, kind] of cases) {
    const { api } = client({ 'GET /user': route });
    await assert.rejects(api.viewer(), (e) => {
      assert.equal(e.kind, kind, JSON.stringify(route));
      if (route.headers?.['x-ratelimit-reset']) assert.equal(e.resetAt, reset * 1000);
      return true;
    });
  }
});

test('the token never shows in an error, even when GitHub repeats it', async () => {
  const { api } = client({
    'GET /user': { status: 422, json: { message: `token ${TOKEN} is odd` } },
    'POST /graphql': { json: { errors: [{ message: `bad ${TOKEN}` }] } },
  });
  for (const run of [() => api.viewer(), () => api.commit('o/r', 'main', A, { headline: 'h' }, { deletions: ['a'] })]) {
    await assert.rejects(run(), (e) => {
      assert.ok(!e.message.includes(TOKEN), e.message);
      assert.ok(!String(e.stack).includes(TOKEN));
      return true;
    });
  }
});

test('a page that stops the client stops the request', async () => {
  const stop = new AbortController();
  const fetch = (_url, init) =>
    new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const api = github({ token: TOKEN, fetch, signal: stop.signal });
  const pending = api.viewer();
  stop.abort();
  await assert.rejects(pending, (e) => e.name === 'AbortError');
});

test('repository names, branches and paths: only plain ones', () => {
  assert.deepEqual(splitRepo('WKDSteve/tasks-vault'), { owner: 'WKDSteve', name: 'tasks-vault' });
  for (const bad of ['a', 'a/b/c', '../b', 'a/..', 'a b/c', '', null]) assert.throws(() => splitRepo(bad), GitHubError);
  assert.ok(validBranch('main') && validBranch('feature/x-1'));
  for (const bad of ['', 'a..b', '/a', 'a/', 'a b', 'x.lock', 'a\u0000']) assert.equal(validBranch(bad), false, bad);
  assert.ok(writablePath('area/ROADMAP/tasks/x.md'));
  for (const bad of ['', '/abs', '../x', 'a//b', 'a/./b', '.GIT/x', 'C:/x']) assert.equal(writablePath(bad), false, bad);
});

test('base64 of large bytes, both ways', () => {
  const bytes = new Uint8Array(200_000).map((_, i) => (i * 31) % 256);
  assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
});
