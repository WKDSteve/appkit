// The working copy of a phone page: an Origin Private File System in memory and a repository in memory that answers
// like appkit-web/github. What comes in, what the phone changed, a pull that never overwrites, one commit.
//
//   node --test test/working-copy.test.mjs        (from web-kit/)

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { GitHubError } from '../src/github.js';
import { askToPersist, gitBlobSha, META_FILE, workingCopy, WorkingCopyError } from '../src/working-copy.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
const text = (bytes) => (bytes === null ? null : dec.decode(bytes));

const notFound = () => new DOMException('not found', 'NotFoundError');

/** A directory handle in memory, as far as the copy uses one; `failWrites` throws on write (a full storage). */
function memDir(name = '', state = { failWrites: null }) {
  const entries = new Map();
  const dir = {
    kind: 'directory',
    name,
    entries,
    state,
    async getDirectoryHandle(n, opts = {}) {
      const e = entries.get(n);
      if (e?.kind === 'directory') return e;
      if (e) throw new DOMException('a file', 'TypeMismatchError');
      if (!opts.create) throw notFound();
      const d = memDir(n, state);
      entries.set(n, d);
      return d;
    },
    async getFileHandle(n, opts = {}) {
      const e = entries.get(n);
      if (e?.kind === 'file') return e;
      if (e) throw new DOMException('a folder', 'TypeMismatchError');
      if (!opts.create) throw notFound();
      const f = memFile(n, new Uint8Array(), state);
      entries.set(n, f);
      return f;
    },
    async removeEntry(n, opts = {}) {
      const e = entries.get(n);
      if (!e) throw notFound();
      if (e.kind === 'directory' && e.entries.size > 0 && !opts.recursive) throw new DOMException('not empty', 'InvalidModificationError');
      entries.delete(n);
    },
    async *values() {
      yield* [...entries.values()];
    },
  };
  return dir;
}

function memFile(name, bytes, state) {
  const file = {
    kind: 'file',
    name,
    bytes,
    async getFile() {
      const b = file.bytes;
      return { size: b.length, arrayBuffer: async () => b.slice().buffer };
    },
    async createWritable() {
      let pending = new Uint8Array();
      return {
        async write(data) {
          if (state.failWrites) throw state.failWrites;
          pending = new Uint8Array(data);
        },
        async close() {
          file.bytes = pending;
        },
      };
    },
  };
  return file;
}

/** A folder the person picked: a tree of `{ path: text }`. */
function picked(files, name = 'vault') {
  const root = memDir(name);
  for (const [path, content] of Object.entries(files)) {
    const parts = path.split('/');
    let dir = root;
    for (const p of parts.slice(0, -1)) {
      if (!dir.entries.has(p)) dir.entries.set(p, memDir(p, root.state));
      dir = dir.entries.get(p);
    }
    dir.entries.set(parts.at(-1), memFile(parts.at(-1), enc.encode(content), root.state));
  }
  return root;
}

const sha1 = (s) => createHash('sha1').update(s).digest('hex');
const blobId = (content) => sha1(Buffer.concat([Buffer.from(`blob ${Buffer.byteLength(content)}\0`), Buffer.from(content)]));

/** A repository in memory with the methods of appkit-web/github's client; commits are trees `{ path: text }`. */
function fakeRepo(initial) {
  const commits = new Map();
  const blobs = new Map();
  let n = 0;
  const add = (files) => {
    n += 1;
    const id = sha1(`commit ${n}`);
    commits.set(id, { ...files });
    for (const c of Object.values(files)) blobs.set(blobId(c), c);
    return id;
  };
  const repo = { head: add(initial), calls: [], asked: [] };
  repo.push = (change) => {
    const files = { ...commits.get(repo.head), ...change };
    for (const [k, v] of Object.entries(files)) if (v === null) delete files[k];
    repo.head = add(files);
  };
  repo.files = () => commits.get(repo.head);
  repo.gh = {
    async head() {
      return { commit: repo.head, tree: `${repo.head.slice(0, 39)}t` };
    },
    async tree(_r, tree, keep) {
      const id = [...commits.keys()].find((c) => `${c.slice(0, 39)}t` === tree);
      return Object.entries(commits.get(id))
        .filter(([p]) => keep(p))
        .map(([path, c]) => ({ path, sha: blobId(c), size: c.length }));
    },
    async blobs(_r, shas) {
      repo.asked.push(...shas);
      return new Map(shas.map((s) => [s, { text: blobs.get(s) }]));
    },
    async blobBytes(_r, sha) {
      return enc.encode(blobs.get(sha));
    },
    async changed(_r, base, head) {
      const a = commits.get(base);
      const b = commits.get(head);
      const out = [];
      for (const [p, c] of Object.entries(b)) if (a[p] !== c) out.push({ path: p, status: a[p] === undefined ? 'added' : 'modified', sha: blobId(c), previous: null });
      for (const p of Object.keys(a)) if (!(p in b)) out.push({ path: p, status: 'removed', sha: null, previous: null });
      return out;
    },
    async commit(_r, branch, expected, message, { additions = [], deletions = [] }) {
      repo.calls.push({ branch, expected, message, additions, deletions });
      if (expected !== repo.head) throw new GitHubError('head-moved', 'moved');
      const change = {};
      for (const a of additions) change[a.path] = dec.decode(a.bytes);
      for (const d of deletions) change[d] = null;
      repo.push(change);
      return repo.head;
    },
  };
  return repo;
}

const keepWork = (path) => path.startsWith('work/');
const VAULT = {
  'work/ROADMAP/tasks/a.md': 'a1\n',
  'work/ROADMAP/tasks/b.md': 'b1\n',
  'secret/ROADMAP/tasks/s.md': 'private\n',
};

async function loaded(files = VAULT) {
  const repo = fakeRepo(files);
  const root = memDir();
  const wc = workingCopy({ root, keep: keepWork });
  await wc.loadFromGitHub(repo.gh, 'o/r', 'main', 1000);
  return { repo, root, wc };
}

test('the Git blob id is the one Git computes', async () => {
  assert.equal(await gitBlobSha(enc.encode('a1\n')), blobId('a1\n'));
  assert.equal(await gitBlobSha(new Uint8Array()), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391', 'the empty blob of Git');
});

test('a repository is loaded with only the kept paths: what is not released is never fetched or stored', async () => {
  const { repo, root, wc } = await loaded();
  assert.deepEqual(await wc.list(), ['work/ROADMAP/tasks/a.md', 'work/ROADMAP/tasks/b.md']);
  assert.ok(!(await root.getDirectoryHandle('files')).entries.has('secret'), 'not in the storage');
  assert.ok(!repo.asked.includes(blobId('private\n')), 'not even fetched');
  const info = await wc.info();
  assert.deepEqual(info, { source: { kind: 'github', repo: 'o/r', branch: 'main' }, head: repo.head, readAt: 1000, files: 2, conflicts: [] });
  assert.deepEqual(await wc.status(), [], 'nothing changed yet');
});

test('changes of the phone: added, modified, deleted, against the commit read', async () => {
  const { wc } = await loaded();
  await wc.write('work/ROADMAP/tasks/a.md', 'a2\n');
  await wc.remove('work/ROADMAP/tasks/b.md');
  await wc.write('work/ROADMAP/tasks/c.md', 'c1\n');
  assert.deepEqual(
    (await wc.status()).map((c) => [c.path, c.kind]),
    [['work/ROADMAP/tasks/a.md', 'modified'], ['work/ROADMAP/tasks/b.md', 'deleted'], ['work/ROADMAP/tasks/c.md', 'added']],
  );
  await wc.write('work/ROADMAP/tasks/a.md', 'a1\n');
  assert.ok(!(await wc.status()).some((c) => c.path.endsWith('a.md')), 'written back as it was: no change');
});

test('a path that is not kept is neither read nor written', async () => {
  const { wc } = await loaded();
  for (const run of [() => wc.write('secret/x.md', 'x'), () => wc.read('secret/ROADMAP/tasks/s.md'), () => wc.remove('secret/x.md'), () => wc.write('work/../secret/x.md', 'x'), () => wc.write('work/.git/config', 'x')]) {
    await assert.rejects(run(), (e) => e instanceof WorkingCopyError && e.kind === 'not-kept');
  }
});

test('a pull takes what only the repository changed, and keeps what only the phone changed', async () => {
  const { repo, wc } = await loaded();
  await wc.write('work/ROADMAP/tasks/b.md', 'b-phone\n');
  repo.push({ 'work/ROADMAP/tasks/a.md': 'a-pc\n', 'work/ROADMAP/tasks/new.md': 'n\n', 'secret/ROADMAP/tasks/s.md': 'p2\n' });
  const result = await wc.pull(repo.gh, 2000);
  assert.deepEqual(result, { head: repo.head, taken: ['work/ROADMAP/tasks/a.md', 'work/ROADMAP/tasks/new.md'], conflicts: [] });
  assert.equal(text(await wc.read('work/ROADMAP/tasks/a.md')), 'a-pc\n');
  assert.equal(text(await wc.read('work/ROADMAP/tasks/b.md')), 'b-phone\n', 'the phone change stays');
  assert.deepEqual((await wc.status()).map((c) => c.path), ['work/ROADMAP/tasks/b.md'], 'and is still a change');
  assert.ok(!repo.asked.includes(blobId('p2\n')), 'a private change is not fetched on a pull either');
});

test('a file both changed is a conflict with both versions, and blocks the commit until it is settled', async () => {
  const { repo, wc } = await loaded();
  await wc.write('work/ROADMAP/tasks/a.md', 'a-phone\n');
  repo.push({ 'work/ROADMAP/tasks/a.md': 'a-pc\n' });
  const result = await wc.pull(repo.gh);
  assert.deepEqual(result.conflicts, ['work/ROADMAP/tasks/a.md']);
  assert.equal(text(await wc.read('work/ROADMAP/tasks/a.md')), 'a-phone\n', 'nothing overwritten');
  assert.equal(text(await wc.theirs('work/ROADMAP/tasks/a.md')), 'a-pc\n');
  await assert.rejects(wc.commit(repo.gh, { headline: 'h' }), (e) => e.kind === 'conflicts');
  assert.equal(repo.calls.length, 0);
  assert.deepEqual((await wc.info()).conflicts, ['work/ROADMAP/tasks/a.md'], 'the conflict survives a reload of the state');
});

test('settling a conflict: mine keeps the phone version as a change, theirs takes the repository version', async () => {
  for (const [choice, expected, changed] of [['mine', 'a-phone\n', true], ['theirs', 'a-pc\n', false]]) {
    const { repo, wc } = await loaded();
    await wc.write('work/ROADMAP/tasks/a.md', 'a-phone\n');
    repo.push({ 'work/ROADMAP/tasks/a.md': 'a-pc\n' });
    await wc.pull(repo.gh);
    await wc.resolve('work/ROADMAP/tasks/a.md', choice);
    assert.equal(text(await wc.read('work/ROADMAP/tasks/a.md')), expected, choice);
    assert.deepEqual((await wc.info()).conflicts, []);
    assert.equal((await wc.status()).some((c) => c.path.endsWith('a.md')), changed, choice);
    await assert.rejects(wc.theirs('work/ROADMAP/tasks/a.md'), (e) => e.kind === 'nothing');
  }
});

test('the repository deleted a file the phone changed: a conflict, theirs deletes, mine keeps it', async () => {
  for (const [choice, exists] of [['theirs', false], ['mine', true]]) {
    const { repo, wc } = await loaded();
    await wc.write('work/ROADMAP/tasks/a.md', 'a-phone\n');
    repo.push({ 'work/ROADMAP/tasks/a.md': null });
    assert.deepEqual((await wc.pull(repo.gh)).conflicts, ['work/ROADMAP/tasks/a.md']);
    assert.equal(await wc.theirs('work/ROADMAP/tasks/a.md'), null);
    await wc.resolve('work/ROADMAP/tasks/a.md', choice);
    assert.equal((await wc.read('work/ROADMAP/tasks/a.md')) !== null, exists, choice);
  }
});

test('the same change on both sides is no conflict', async () => {
  const { repo, wc } = await loaded();
  await wc.write('work/ROADMAP/tasks/a.md', 'same\n');
  repo.push({ 'work/ROADMAP/tasks/a.md': 'same\n' });
  assert.deepEqual((await wc.pull(repo.gh)).conflicts, []);
  assert.deepEqual(await wc.status(), []);
});

test('a pull reads the tree when GitHub cannot list the changes whole', async () => {
  const { repo, wc } = await loaded();
  repo.push({ 'work/ROADMAP/tasks/a.md': 'a-pc\n', 'work/ROADMAP/tasks/b.md': null });
  repo.gh.changed = async () => null;
  const result = await wc.pull(repo.gh);
  assert.deepEqual(result.taken, ['work/ROADMAP/tasks/a.md', 'work/ROADMAP/tasks/b.md']);
  assert.deepEqual(await wc.list(), ['work/ROADMAP/tasks/a.md']);
});

test('a commit writes the phone changes in one, on top of the commit read, and the copy then stands on it', async () => {
  const { repo, wc } = await loaded();
  const read = repo.head;
  await wc.write('work/ROADMAP/tasks/a.md', 'a2\n');
  await wc.remove('work/ROADMAP/tasks/b.md');
  const oid = await wc.commit(repo.gh, { headline: 'tasks(work): from the phone' });
  assert.equal(oid, repo.head);
  const [call] = repo.calls;
  assert.equal(call.expected, read);
  assert.deepEqual(call.additions.map((a) => [a.path, dec.decode(a.bytes)]), [['work/ROADMAP/tasks/a.md', 'a2\n']]);
  assert.deepEqual(call.deletions, ['work/ROADMAP/tasks/b.md']);
  assert.equal(repo.files()['secret/ROADMAP/tasks/s.md'], 'private\n', 'what the phone does not hold stays as it is');
  assert.deepEqual(await wc.status(), []);
  assert.equal((await wc.info()).head, oid);
  await assert.rejects(wc.commit(repo.gh, { headline: 'h' }), (e) => e.kind === 'nothing');
});

test('a branch that moved: the commit is refused and the copy keeps its changes for after the pull', async () => {
  const { repo, wc } = await loaded();
  await wc.write('work/ROADMAP/tasks/b.md', 'b2\n');
  repo.push({ 'work/ROADMAP/tasks/a.md': 'a-pc\n' });
  await assert.rejects(wc.commit(repo.gh, { headline: 'h' }), (e) => e.kind === 'head-moved');
  assert.deepEqual((await wc.status()).map((c) => c.path), ['work/ROADMAP/tasks/b.md']);
  await wc.pull(repo.gh);
  await wc.commit(repo.gh, { headline: 'h' });
  assert.equal(repo.files()['work/ROADMAP/tasks/b.md'], 'b2\n');
  assert.equal(repo.files()['work/ROADMAP/tasks/a.md'], 'a-pc\n');
});

test('a folder without Git: only kept, no hidden folders, no pull and no commit, and it can be written back', async () => {
  const folder = picked({ 'work/x.md': 'x', 'work/.hidden/y.md': 'y', '.git/config': 'c', 'secret/z.md': 'z' });
  const wc = workingCopy({ root: memDir(), keep: keepWork });
  const result = await wc.loadFromFolder(folder, 5);
  assert.deepEqual(result, { files: 1, skipped: { notKept: 1, tooBig: 0 } });
  assert.deepEqual(await wc.list(), ['work/x.md']);
  assert.deepEqual(await wc.status(), []);
  assert.equal((await wc.info()).source.kind, 'folder');
  await assert.rejects(wc.pull(fakeRepo({}).gh), (e) => e.kind === 'no-repository');
  await assert.rejects(wc.commit(fakeRepo({}).gh, { headline: 'h' }), (e) => e.kind === 'no-repository');
  await wc.write('work/x.md', 'x2');
  const target = memDir('out');
  assert.equal(await wc.exportTo(target), 1);
  const back = await (await target.getDirectoryHandle('work')).getFileHandle('x.md');
  assert.equal(dec.decode(back.bytes), 'x2');
});

test('a full storage is said as such', async () => {
  const repo = fakeRepo(VAULT);
  const root = memDir();
  root.state.failWrites = new DOMException('full', 'QuotaExceededError');
  const wc = workingCopy({ root, keep: keepWork });
  await assert.rejects(wc.loadFromGitHub(repo.gh, 'o/r', 'main'), (e) => e instanceof WorkingCopyError && e.kind === 'full');
});

test('before anything is loaded, and with a damaged state, the copy says so', async () => {
  const root = memDir();
  const wc = workingCopy({ root, keep: keepWork });
  assert.equal(await wc.info(), null);
  await assert.rejects(wc.status(), (e) => e.kind === 'empty');
  await assert.rejects(wc.write('work/a.md', 'x'), (e) => e.kind === 'empty');
  const f = await root.getFileHandle(META_FILE, { create: true });
  f.bytes = enc.encode('{not json');
  await assert.rejects(wc.info(), (e) => e.kind === 'damaged');
});

test('forget deletes everything of the copy', async () => {
  const { root, wc } = await loaded();
  await wc.forget();
  assert.equal(root.entries.size, 0);
  assert.equal(await wc.info(), null);
});

test('operations run one after the other: a write during a pull waits for it', async () => {
  const { repo, wc } = await loaded();
  repo.push({ 'work/ROADMAP/tasks/a.md': 'a-pc\n' });
  const order = [];
  const pulling = wc.pull(repo.gh).then(() => order.push('pull'));
  const writing = wc.write('work/ROADMAP/tasks/a.md', 'a-phone\n').then(() => order.push('write'));
  await Promise.all([pulling, writing]);
  assert.deepEqual(order, ['pull', 'write']);
  assert.equal(text(await wc.read('work/ROADMAP/tasks/a.md')), 'a-phone\n', 'the write came after the pull, as a change');
  assert.deepEqual((await wc.status()).map((c) => c.kind), ['modified']);
});

test('a failed operation does not stop the next one', async () => {
  const { wc } = await loaded();
  await assert.rejects(wc.write('secret/x', 'x'));
  await wc.write('work/ROADMAP/tasks/a.md', 'ok\n');
  assert.equal(text(await wc.read('work/ROADMAP/tasks/a.md')), 'ok\n');
});

test('asking to persist the storage: granted, refused, already, or no StorageManager', async () => {
  assert.equal(await askToPersist({ persisted: async () => false, persist: async () => true }), 'granted');
  assert.equal(await askToPersist({ persisted: async () => false, persist: async () => false }), 'refused');
  assert.equal(await askToPersist({ persisted: async () => true, persist: async () => assert.fail('asked again') }), 'granted');
  assert.equal(await askToPersist(undefined), 'unknown');
});

test('a text GitHub gives for bytes that are not UTF-8 is not stored: the raw bytes are, unchanged', async () => {
  const raw = Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x0a]); // "cafe" with a Latin-1 e acute
  const sha = createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${raw.length}\0`), raw])).digest('hex');
  const rawFetched = [];
  const gh = {
    head: async () => ({ commit: 'c'.repeat(40), tree: 't'.repeat(40) }),
    tree: async () => [{ path: 'work/latin.md', sha, size: raw.length }],
    blobs: async () => new Map([[sha, { text: dec.decode(raw) }]]),
    blobBytes: async (_r, s) => {
      rawFetched.push(s);
      return raw;
    },
  };
  const wc = workingCopy({ root: memDir(), keep: keepWork });
  await wc.loadFromGitHub(gh, 'o/r', 'main');
  assert.deepEqual(rawFetched, [sha]);
  assert.deepEqual([...(await wc.read('work/latin.md'))], [...raw]);
  assert.deepEqual(await wc.status(), [], 'reading a file does not change it');
});

test('a file named like a property of Object is a path like any other', async () => {
  const repo = fakeRepo({ constructor: 'c\n', ['__proto__']: 'p\n', toString: 't\n' });
  const wc = workingCopy({ root: memDir(), keep: () => true });
  await wc.loadFromGitHub(repo.gh, 'o/r', 'main');
  assert.equal((await wc.info()).files, 3);
  assert.deepEqual(await wc.status(), []);
  await wc.write('constructor', 'c2\n');
  await wc.write('valueOf', 'v\n');
  assert.deepEqual(
    (await wc.status()).map((c) => [c.path, c.kind]),
    [['constructor', 'modified'], ['valueOf', 'added']],
  );
  repo.push({ ['__proto__']: 'p2\n' });
  await wc.pull(repo.gh);
  await wc.commit(repo.gh, { headline: 'h' });
  assert.deepEqual(await wc.status(), [], '__proto__ stays in the state across pull and commit');
  assert.equal(Object.getOwnPropertyDescriptor(repo.files(), '__proto__')?.value, 'p2\n');
});

test('a conflict a later pull settles leaves no version of the repository behind', async () => {
  const { repo, root, wc } = await loaded();
  await wc.write('work/ROADMAP/tasks/a.md', 'a-phone\n');
  repo.push({ 'work/ROADMAP/tasks/a.md': 'a-pc\n' });
  await wc.pull(repo.gh);
  await wc.write('work/ROADMAP/tasks/a.md', 'a-pc\n'); // the person took the PC's text by hand
  repo.push({ 'work/ROADMAP/tasks/a.md': 'a-pc2\n' });
  const result = await wc.pull(repo.gh);
  assert.deepEqual(result.conflicts, []);
  assert.equal(text(await wc.read('work/ROADMAP/tasks/a.md')), 'a-pc2\n');
  const theirs = await root.getDirectoryHandle('theirs');
  const tasks = await (await (await theirs.getDirectoryHandle('work')).getDirectoryHandle('ROADMAP')).getDirectoryHandle('tasks');
  assert.ok(!tasks.entries.has('a.md'), 'theirs/ of the settled conflict is gone');
});

async function copyWithCount(files) {
  const root = memDir();
  const repo = fakeRepo(files);
  const copy = workingCopy({ root, keep: () => true });
  await copy.loadFromGitHub(repo.gh, 'me/vault', 'main');
  let fetched = 0;
  const fetchRaw = repo.gh.blobBytes;
  repo.gh.blobBytes = async (...args) => {
    fetched += 1;
    return fetchRaw(...args);
  };
  return { root, repo, copy, fetched: () => fetched };
}

test('the version read of a changed or deleted file is kept: no network needed, and only for what changed', async () => {
  const { root, copy, fetched } = await copyWithCount({ 'a.md': 'one', 'dir/b.md': 'two', 'c.md': 'three' });
  await copy.write('a.md', 'mine');
  await copy.write('a.md', 'mine again');
  await copy.remove('dir/b.md');
  await copy.write('new.md', 'x');
  assert.equal(text(await copy.base('a.md')), 'one');
  assert.equal(text(await copy.base('dir/b.md')), 'two');
  assert.equal(await copy.base('new.md'), null);
  assert.equal(text(await copy.base('c.md')), 'three'); // unchanged: the file itself
  assert.deepEqual([...root.entries.get('base').entries.keys()].sort(), ['a.md', 'dir']);
  assert.equal(fetched(), 0);
});

test('a version not kept is fetched once and then kept; without a client, or with other bytes, it is said', async () => {
  const { root, repo, copy, fetched } = await copyWithCount({ 'a.md': 'one' });
  // Changed beside the copy (not through write): nothing was kept.
  root.entries.get('files').entries.get('a.md').bytes = enc.encode('other');
  await assert.rejects(copy.base('a.md'), { name: 'WorkingCopyError', kind: 'not-stored' });
  const offline = { blobBytes: async () => Promise.reject(new GitHubError('unreachable', 'no network')) };
  await assert.rejects(copy.base('a.md', offline), { kind: 'unreachable' });
  await assert.rejects(copy.base('a.md', { blobBytes: async () => enc.encode('wrong') }), { kind: 'damaged' });
  assert.equal(text(await copy.base('a.md', repo.gh)), 'one');
  assert.equal(text(await copy.base('a.md')), 'one');
  assert.equal(fetched(), 1);
  await assert.rejects(copy.base('../x'), { kind: 'not-kept' });
});

test('the version read follows a pull, a settled conflict and a commit', async () => {
  const { root, repo, copy, fetched } = await copyWithCount({ 'a.md': 'one', 'b.md': 'two' });
  await copy.write('a.md', 'mine');
  await copy.write('b.md', 'mine b');
  repo.push({ 'a.md': 'theirs' });
  await copy.pull(repo.gh);
  assert.equal(text(await copy.base('a.md')), 'theirs'); // the repository's side of the conflict
  assert.equal(text(await copy.base('b.md')), 'two');
  await copy.resolve('a.md', 'mine');
  assert.equal(text(await copy.base('a.md')), 'theirs');
  assert.equal(fetched(), 0);
  repo.gh.commit = async () => 'f'.repeat(40);
  await copy.commit(repo.gh, { headline: 'h' });
  assert.equal(text(await copy.base('a.md')), 'mine');
  assert.equal(root.entries.get('base').entries.size, 0);
  await copy.forget();
  assert.equal(root.entries.has('base'), false);
});

test('a full storage for the kept version does not stop the write of the person', async () => {
  const { root, copy } = await copyWithCount({ 'a.md': 'one' });
  const getDirectory = root.getDirectoryHandle.bind(root);
  root.getDirectoryHandle = async (n, opts) => {
    if (n === 'base' && opts?.create) throw new DOMException('full', 'QuotaExceededError');
    return getDirectory(n, opts);
  };
  await copy.write('a.md', 'mine');
  assert.equal(text(await copy.read('a.md')), 'mine');
});
