// A repository as a folder that is only read, over the real client against a GitHub in memory: what is fetched and when,
// that the reader of picked folders reads it, and what is refused. No network.
//
//   node --test test/github-folder.test.mjs        (from web-kit/)

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FolderLimitError, readFileAt, readFolder } from '../src/folder-files.js';
import { github } from '../src/github.js';
import { githubFolder } from '../src/github-folder.js';
import { gitBlobSha } from '../src/working-copy.js';

const COMMIT = 'c'.repeat(40);
const TREE = 'd'.repeat(40);
const bytes = (text) => new TextEncoder().encode(text);

/** A GitHub with one repository; `lie` maps a path to the text GraphQL gives for it instead of the real one. */
async function repository(files, { lie = {}, extra = [] } = {}) {
  const calls = [];
  const bySha = new Map();
  const tree = [...extra];
  for (const [path, content] of Object.entries(files)) {
    const data = typeof content === 'string' ? bytes(content) : content;
    const sha = await gitBlobSha(data);
    bySha.set(sha, { data, text: lie[path] ?? new TextDecoder().decode(data) });
    tree.push({ type: 'blob', mode: '100644', path, sha, size: data.byteLength });
  }
  const json = (value) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
  const fetch = async (url, init) => {
    const { origin, pathname } = new URL(url);
    assert.equal(origin, 'https://api.github.com');
    const call = pathname === '/graphql' ? 'graphql' : pathname.replace('/repos/me/vault/', '');
    calls.push(call);
    if (call === 'graphql') {
      const { variables } = JSON.parse(init.body);
      const asked = Object.entries(variables).filter(([k]) => /^o\d+$/.test(k));
      const repo = Object.fromEntries(asked.map(([k, sha]) => [`b${k.slice(1)}`, { text: bySha.get(sha).text, isBinary: false, isTruncated: false }]));
      return json({ data: { repository: repo } });
    }
    if (call === 'branches/main') return json({ name: 'main', commit: { sha: COMMIT, commit: { tree: { sha: TREE } } } });
    if (call.startsWith('git/trees/')) return json({ sha: TREE, truncated: false, tree });
    if (call.startsWith('git/blobs/')) {
      const { data } = bySha.get(call.slice('git/blobs/'.length));
      return json({ encoding: 'base64', content: Buffer.from(data).toString('base64') });
    }
    return new Response('{}', { status: 404 });
  };
  return { gh: github({ token: 'made-up', fetch }), calls };
}

const everything = { keep: () => true };
const all = { dir: () => true, file: () => true };
const text = (b) => new TextDecoder().decode(b);

test('the reader of picked folders reads a repository, with every byte as Git has it', async () => {
  const odd = Uint8Array.from([0x61, 0xff, 0x0a]);
  const { gh } = await repository({ 'README.md': '# a\r\n', 'work/ROADMAP/a b.md': 'ü', 'work/odd.md': odd, '__x/y.md': '' });
  const { folder, commit, files } = await githubFolder(gh, 'me/vault', 'main', everything);
  assert.equal(folder.name, 'vault');
  assert.equal(commit, COMMIT);
  assert.equal(files, 4);
  const read = await readFolder(folder, all);
  assert.deepEqual([...read.files.keys()], ['README.md', '__x/y.md', 'work/ROADMAP/a b.md', 'work/odd.md']);
  assert.equal(text(read.files.get('README.md')), '# a\r\n');
  assert.deepEqual(read.files.get('work/odd.md'), odd, 'a file that is no UTF-8');
  assert.deepEqual(read.stamps.get('README.md'), { size: 5, lastModified: undefined });
});

test('only kept files are there, and only those to load are fetched at once', async () => {
  const picture = Uint8Array.from([0, 1, 2, 255]);
  const { gh, calls } = await repository({ 'a.md': 'a', 'assets/p.png': picture, 'src/x.js': 'x' });
  const { folder, files } = await githubFolder(gh, 'me/vault', 'main', {
    keep: (path) => !path.startsWith('src/'),
    load: (path) => path.endsWith('.md'),
  });
  assert.equal(files, 2);
  assert.equal(await readFileAt(folder, 'src/x.js', 100), 'missing');
  const raw = () => calls.filter((c) => c.startsWith('git/blobs/')).length;
  assert.equal(raw(), 0);
  const first = await readFileAt(folder, 'assets/p.png', 100);
  assert.deepEqual(first.bytes, picture);
  first.bytes[0] = 9;
  assert.deepEqual((await readFileAt(folder, 'assets/p.png', 100)).bytes, picture, 'a reader changes only its copy');
  assert.equal(raw(), 1, 'fetched once');
});

test('a text that is not the blob is fetched raw', async () => {
  const { gh, calls } = await repository({ 'a.md': 'whole' }, { lie: { 'a.md': 'who' } });
  const { folder } = await githubFolder(gh, 'me/vault', 'main', everything);
  assert.equal(text((await readFileAt(folder, 'a.md', 100)).bytes), 'whole');
  assert.equal(calls.filter((c) => c.startsWith('git/blobs/')).length, 1);
});

test('many files come in batches, each once, and the first failure ends it', async () => {
  const many = Object.fromEntries(Array.from({ length: 950 }, (_, i) => [`n/${i}.md`, `file ${i % 900}`]));
  const { gh, calls } = await repository(many);
  const { folder } = await githubFolder(gh, 'me/vault', 'main', everything);
  const read = await readFolder(folder, all);
  assert.equal(read.files.size, 950);
  for (const [path, data] of read.files) assert.equal(text(data), many[path]);
  assert.equal(calls.filter((c) => c === 'graphql').length, 9, 'the 50 that are the same are asked for once');

  let asked = 0;
  const broken = { ...gh, blobs: async () => Promise.reject(new Error(`no ${++asked}`)) };
  await assert.rejects(githubFolder(broken, 'me/vault', 'main', everything), /no 1/);
  assert.ok(asked <= 4, `${asked} batches after the first failure`);
});

test('a path with an unsafe part is left out', async () => {
  const blob = (path) => ({ type: 'blob', mode: '100644', path, sha: 'e'.repeat(40), size: 1 });
  const { gh } = await repository({ 'a.md': 'a' }, { extra: ['../x.md', 'b/../../x.md', '/x.md', 'b\\x.md', '__proto__/x.md'].map(blob) });
  const { folder } = await githubFolder(gh, 'me/vault', 'main', everything);
  assert.deepEqual([...(await readFolder(folder, all)).files.keys()], ['a.md']);
});

test('a repository over a budget is refused before a file is fetched', async () => {
  const { gh, calls } = await repository({ 'a.md': 'aaaa', 'b.md': 'bbbb', 'c.md': 'cccc' });
  const over = (limits) => githubFolder(gh, 'me/vault', 'main', { ...everything, limits });
  await assert.rejects(over({ maxFiles: 2 }), (e) => e instanceof FolderLimitError && e.limit === 'maxFiles');
  await assert.rejects(over({ maxTotalBytes: 10 }), (e) => e instanceof FolderLimitError && e.limit === 'maxTotalBytes');
  assert.ok(!calls.includes('graphql'));
  // One file that is too large costs nothing until it is read.
  const { files } = await over({ maxFileBytes: 3, maxTotalBytes: 3 });
  assert.equal(files, 3);
  assert.ok(!calls.includes('graphql'));
});

test('nothing can be written', async () => {
  const { gh } = await repository({ 'a/b.md': 'a' });
  const { folder } = await githubFolder(gh, 'me/vault', 'main', everything);
  for await (const entry of folder.values()) {
    for (const way of ['createWritable', 'getFileHandle', 'getDirectoryHandle', 'removeEntry']) {
      assert.equal(entry[way], undefined);
      assert.equal(folder[way], undefined);
    }
  }
});
