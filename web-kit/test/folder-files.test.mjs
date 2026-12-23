// The folder reader and the change list of a web variant, with a fake picked folder and a small in-memory file system
// standing in for the VM's. The cases are those of tasks-desktop's ui/web/vault-files.test.mjs.
//
//   node --test test/folder-files.test.mjs        (from web-kit/)

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cutAtCharacter,
  DEFAULT_LIMITS,
  filesRecord,
  FolderLimitError,
  FolderMount,
  folderStamps,
  plainDir,
  portableName,
  readFileAt,
  readFolder,
  safeName,
  signatureOf,
  stubOf,
  stubPath,
} from '../src/folder-files.js';
import { fakeDisk } from './fake-folder.mjs';

/** What the app of these tests reads: text files anywhere, one named file at the root. */
const SELECT = {
  dir: plainDir,
  file: (path) => path.toLowerCase().endsWith('.md') || path === 'areas.json',
};
const read = (root, limits, select = SELECT) => readFolder(root, select, limits);

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);

/** A picked folder: a tree of { name: string | tree }; `sizes` overrides what getFile() announces. */
function folder(tree, name = 'vault', sizes = {}, prefix = '') {
  return {
    kind: 'directory',
    name,
    async *values() {
      for (const [n, v] of Object.entries(tree)) {
        if (typeof v === 'string' || v instanceof Uint8Array) {
          const bytes = typeof v === 'string' ? enc(v) : v;
          const path = prefix + n;
          yield {
            kind: 'file',
            name: n,
            async getFile() {
              if (sizes[path] === 'throw') throw new Error('gone');
              return { size: sizes[path] ?? bytes.byteLength, arrayBuffer: async () => bytes.buffer.slice(0) };
            },
          };
        } else {
          yield folder(v, n, sizes, `${prefix}${n}/`);
        }
      }
    },
  };
}

/** The slice of Emscripten's FS the mount uses, over a Map. */
function memfs() {
  const dirs = new Set(['/']);
  const files = new Map();
  const err = (m) => Object.assign(new Error(m), { errno: 44 });
  const parent = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
  return {
    dirs,
    files,
    stat(p) {
      if (dirs.has(p)) return { mode: 0o040755, size: 0, mtime: new Date() };
      if (files.has(p)) return { mode: 0o100644, size: files.get(p).byteLength, mtime: new Date() };
      throw err(`ENOENT ${p}`);
    },
    readdir(p) {
      if (!dirs.has(p)) throw err(`ENOTDIR ${p}`);
      const base = p === '/' ? '/' : `${p}/`;
      const names = new Set(['.', '..']);
      for (const d of dirs) if (d !== p && d.startsWith(base) && !d.slice(base.length).includes('/')) names.add(d.slice(base.length));
      for (const f of files.keys()) if (f.startsWith(base) && !f.slice(base.length).includes('/')) names.add(f.slice(base.length));
      return [...names];
    },
    mkdir(p) {
      if (dirs.has(p) || files.has(p)) throw err(`EEXIST ${p}`);
      if (!dirs.has(parent(p))) throw err(`ENOENT ${parent(p)}`);
      dirs.add(p);
    },
    rmdir(p) {
      dirs.delete(p);
    },
    unlink(p) {
      files.delete(p);
    },
    writeFile(p, data) {
      if (!dirs.has(parent(p))) throw err(`ENOENT ${parent(p)}`);
      files.set(p, typeof data === 'string' ? enc(data) : data.slice());
    },
    readFile(p, opts) {
      if (!files.has(p)) throw err(`ENOENT ${p}`);
      return opts?.encoding === 'utf8' ? dec(files.get(p)) : files.get(p).slice();
    },
  };
}

test('which names become paths', () => {
  for (const ok of ['a.md', 'Ä ö.md', 'with space.md', '.hidden']) assert.equal(safeName(ok), true, ok);
  for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'a\0b', 'x'.repeat(256), 3, null, undefined, 'a\ud800', '__proto__']) {
    assert.equal(safeName(bad), false, String(bad));
  }
});

test('a folder is read into relative paths, in a fixed order, without what is not a task file', async () => {
  const dir = folder({
    'areas.json': '{}',
    'readme.txt': 'no',
    '.git': { 'HEAD.md': 'no' },
    node_modules: { 'x.md': 'no' },
    zeta: { ROADMAP: { tasks: { 'b.md': 'B', 'a.md': 'A' } }, 'areas.json': 'not at the root' },
    alpha: { 'z.md': 'Z' },
  });
  const got = await read(dir);
  assert.deepEqual([...got.files.keys()], ['alpha/z.md', 'areas.json', 'zeta/ROADMAP/tasks/a.md', 'zeta/ROADMAP/tasks/b.md']);
  assert.equal(dec(got.files.get('zeta/ROADMAP/tasks/a.md')), 'A');
  assert.equal(got.totalBytes, 1 + 2 + 1 + 1);
  assert.deepEqual(got.skipped, []);
});

test('a hostile name never becomes a path', async () => {
  const dir = {
    kind: 'directory',
    name: 'v',
    async *values() {
      for (const name of ['..', 'a/b.md', 'c\\d.md', 'e\0.md', '']) {
        yield { kind: 'file', name, getFile: async () => ({ size: 1, arrayBuffer: async () => enc('x').buffer }) };
      }
      yield { kind: 'directory', name: '../up', values: async function* () {} };
      yield { kind: 'file', name: 'fine.md', getFile: async () => ({ size: 1, arrayBuffer: async () => enc('x').buffer }) };
    },
  };
  const got = await read(dir);
  assert.deepEqual([...got.files.keys()], ['fine.md']);
  assert.equal(got.skipped.length, 6);
  assert.ok(got.skipped.every((s) => s.reason === 'name'));
});

test('a file over the cap is skipped and reported, by the announced size and by the bytes in hand', async () => {
  const big = new Uint8Array(11);
  const dir = folder({ 'small.md': 'ok', 'big.md': big, 'liar.md': 'x' }, 'v', { 'liar.md': 5 });
  const got = await read(dir, { maxFileBytes: 10 });
  assert.deepEqual([...got.files.keys()], ['liar.md', 'small.md']);
  assert.deepEqual(got.skipped, [{ path: 'big.md', reason: 'too-large' }]);

  const liar = folder({ 'liar.md': big }, 'v', { 'liar.md': 1 });
  const got2 = await read(liar, { maxFileBytes: 10 });
  assert.deepEqual(got2.skipped, [{ path: 'liar.md', reason: 'too-large' }], 'the announced size was a lie');
});

test('a file that cannot be read is skipped and reported', async () => {
  const dir = folder({ 'a.md': 'x', 'b.md': 'y' }, 'v', { 'a.md': 'throw' });
  const got = await read(dir);
  assert.deepEqual([...got.files.keys()], ['b.md']);
  assert.deepEqual(got.skipped, [{ path: 'a.md', reason: 'unreadable' }]);
});

test('a folder over a budget is refused as a whole', async () => {
  const many = folder({ 'a.md': '1', 'b.md': '2', 'c.md': '3' });
  await assert.rejects(read(many, { maxFiles: 2 }), (e) => e instanceof FolderLimitError && e.limit === 'maxFiles');
  const heavy = folder({ 'a.md': '123456', 'b.md': '123456' });
  await assert.rejects(read(heavy, { maxTotalBytes: 10 }), (e) => e.limit === 'maxTotalBytes');
  const deep = folder({ a: { b: { c: { 'x.md': 'x' } } } });
  await assert.rejects(read(deep, { maxDepth: 2 }), (e) => e.limit === 'maxDepth');
  assert.ok((await read(deep, { maxDepth: 3 })).files.has('a/b/c/x.md'));
  assert.ok(DEFAULT_LIMITS.maxFiles > 0 && DEFAULT_LIMITS.maxDepth > 0);
});

test('a loaded vault shows no changes, and then exactly what the engine added, changed and removed', () => {
  const fs = memfs();
  const m = new FolderMount(fs, '/vault');
  m.load(new Map([['A/ROADMAP/tasks/a.md', enc('one')], ['A/ROADMAP/tasks/b.md', enc('two')], ['areas.json', enc('{}')]]));
  assert.equal(dec(fs.readFile('/vault/A/ROADMAP/tasks/a.md')), 'one', 'the files are in the VM');
  assert.deepEqual(m.changes(), { added: [], modified: [], removed: [], removedDirs: [] });

  fs.mkdir('/vault/A/Backlog');
  fs.writeFile('/vault/A/Backlog/done.md', 'new');
  fs.writeFile('/vault/A/ROADMAP/tasks/a.md', 'one!');
  fs.unlink('/vault/A/ROADMAP/tasks/b.md');
  assert.deepEqual(m.changes(), {
    added: ['A/Backlog/done.md'],
    modified: ['A/ROADMAP/tasks/a.md'],
    removed: ['A/ROADMAP/tasks/b.md'],
    removedDirs: [],
  });
  assert.equal(dec(m.read('A/ROADMAP/tasks/a.md')), 'one!');
  assert.equal(m.read('A/ROADMAP/tasks/b.md'), undefined);
  assert.equal(m.read('A/ROADMAP'), undefined, 'a folder is not a file to write back');

  m.accept();
  assert.deepEqual(m.changes(), { added: [], modified: [], removed: [], removedDirs: [] }, 'after the write-back there is nothing left');
});

test('a write of the same bytes is no change, a write of other bytes of the same size is', () => {
  const fs = memfs();
  const m = new FolderMount(fs, '/vault');
  m.load(new Map([['a.md', enc('abc')]]));
  fs.writeFile('/vault/a.md', 'abc');
  assert.deepEqual(m.changes().modified, []);
  fs.writeFile('/vault/a.md', 'abd');
  assert.deepEqual(m.changes().modified, ['a.md']);
});

test('the loaded state is a copy: changing the caller\'s array later is no engine change', () => {
  const fs = memfs();
  const m = new FolderMount(fs, '/vault');
  const bytes = enc('abc');
  m.load(new Map([['a.md', bytes]]));
  bytes[0] = 0;
  assert.deepEqual(m.changes(), { added: [], modified: [], removed: [], removedDirs: [] });
});

test('loading again replaces the vault, and a root outside the VM is refused', () => {
  const fs = memfs();
  const m = new FolderMount(fs, '/vault');
  m.load(new Map([['old/x.md', enc('x')]]));
  m.load(new Map([['new/y.md', enc('y')]]));
  assert.equal(m.read('old/x.md'), undefined, 'the old vault is gone from the VM');
  assert.equal(dec(m.read('new/y.md')), 'y');
  assert.deepEqual(m.changes(), { added: [], modified: [], removed: [], removedDirs: [] });
  for (const bad of ['vault', '/', '/vault/', '/a/../b', '//a', '']) assert.throws(() => new FolderMount(fs, bad), /absolute folder/, bad);
});

test('a folder the engine took away is told, a folder it left alone is not, also when it is empty now', () => {
  const fs = memfs();
  const m = new FolderMount(fs, '/vault');
  m.load(new Map([['A/tasks/keep/k.md', enc('k')], ['A/tasks/fold/f.md', enc('f')], ['A/tasks/fold/sub/s.md', enc('s')], ['A/tasks/x.md', enc('x')]]));
  fs.unlink('/vault/A/tasks/x.md');
  assert.deepEqual(m.changes().removedDirs, [], 'a file removed from a folder that stays');
  fs.unlink('/vault/A/tasks/keep/k.md');
  assert.deepEqual(m.changes().removedDirs, [], 'a folder that is empty but still there');
  fs.unlink('/vault/A/tasks/fold/f.md');
  fs.unlink('/vault/A/tasks/fold/sub/s.md');
  fs.rmdir('/vault/A/tasks/fold/sub');
  fs.rmdir('/vault/A/tasks/fold');
  assert.deepEqual(m.changes().removedDirs, ['A/tasks/fold', 'A/tasks/fold/sub']);
});

test('accept with a list takes over just those files and leaves every other change pending', () => {
  const fs = memfs();
  const m = new FolderMount(fs, '/vault');
  m.load(new Map([['a.md', enc('a')], ['b.md', enc('b')], ['c.md', enc('c')]]));
  fs.writeFile('/vault/a.md', 'a2');
  fs.writeFile('/vault/b.md', 'b2');
  fs.writeFile('/vault/new.md', 'n');
  fs.unlink('/vault/c.md');
  m.accept({ added: ['new.md'], modified: ['a.md'], removed: ['c.md'], removedDirs: [] });
  assert.deepEqual(m.changes(), { added: [], modified: ['b.md'], removed: [], removedDirs: [] }, 'only b.md is still to write');
  m.accept();
  assert.deepEqual(m.changes().modified, []);
});

test('the reader notes the time and the size of every file it took', async () => {
  const dir = {
    kind: 'directory',
    name: 'v',
    async *values() {
      yield { kind: 'file', name: 'a.md', async getFile() { return { size: 3, lastModified: 1234, arrayBuffer: async () => enc('abc').buffer }; } };
      yield { kind: 'file', name: 'b.md', async getFile() { return { size: 1, arrayBuffer: async () => enc('b').buffer }; } };
    },
  };
  const got = await read(dir);
  assert.deepEqual(got.stamps.get('a.md'), { size: 3, lastModified: 1234 });
  assert.deepEqual(got.stamps.get('b.md'), { size: 1, lastModified: undefined }, 'a handle that tells no time gives none');
  assert.deepEqual([...got.stamps.keys()], [...got.files.keys()]);
});

// -- what is new here -----------------------------------------------------------------------------------------------------

test('which names a new file may get', () => {
  for (const ok of ['a.md', 'Ä ö.md', '.hidden', 'console', 'com', 'com10', 'null', 'x.nul', 'a b.c']) assert.equal(portableName(ok), true, ok);
  for (const bad of ['nul', 'NUL.md', 'con .txt', 'Com1', 'lpt9.a.b', 'COM\u00b2', 'CONIN$', 'a.', 'a ', 'a:b', 'a\tb', 'a?', '..', '', 'a/b', undefined]) {
    assert.equal(portableName(bad), false, JSON.stringify(bad));
  }
});

test('the selection decides: a folder left out, a folder taken whole, a file at the root only', async () => {
  const disk = fakeDisk({
    'areas.json': '{}',
    'sub/areas.json': 'no',
    '.git/x.md': 'no',
    'sub/node_modules/y.md': 'no',
    'sub/assets/a.png': 'png',
    'sub/assets/deep/b.bin': 'bin',
    'sub/assets/.git/c.md': 'no',
    'other/a.png': 'no',
  });
  const asked = [];
  const select = {
    ...SELECT,
    dir(path, siblings) {
      asked.push([path, siblings?.length]);
      return path === 'sub/assets' ? 'all' : plainDir(path);
    },
  };
  const got = await read(disk.root, {}, select);
  assert.deepEqual([...got.files.keys()], ['areas.json', 'sub/assets/a.png', 'sub/assets/deep/b.bin']);
  assert.deepEqual(asked.find(([path]) => path === 'sub'), ['sub', 4], 'with what lies beside the folder');
  assert.deepEqual([...(await folderStamps(disk.root, select)).keys()], [...got.files.keys()], 'the look sees the same files');
});

test('a reader or a look without a selection is refused', async () => {
  const disk = fakeDisk({ 'a.md': 'x' });
  for (const select of [undefined, {}, { dir: plainDir }]) {
    await assert.rejects(readFolder(disk.root, select), /needs the functions dir\(path\) and file\(path\)/);
    await assert.rejects(folderStamps(disk.root, select), /needs the functions dir\(path\) and file\(path\)/);
  }
});

test('a stub stands for a file: its name in the VM, the size and time of the real file, no byte of it read', async () => {
  const disk = fakeDisk({ 'a.md': 'a', 'v/film.mp4': 'x'.repeat(50) });
  const node = disk.root.__node.children.get('v').children.get('film.mp4');
  Object.defineProperty(node, 'bytes', { get: () => ({ byteLength: 50, slice: () => assert.fail('the content was read') }) });
  const select = { dir: plainDir, file: () => true, stub: (path, size) => size > 10 };
  const got = await read(disk.root, { maxFileBytes: 20 }, select);
  assert.deepEqual([...got.stubs], ['v/film.mp4']);
  assert.equal(stubPath(got.files.get('v/film.mp4')), 'v/film.mp4');
  assert.equal(got.stamps.get('v/film.mp4').size, 50);
  assert.deepEqual(got.skipped, []);
  assert.equal(got.totalBytes, 1 + stubOf('v/film.mp4').byteLength);
  for (const none of ['', 'text', '\0', '\0appkit-web-stub/1\n', '\0appkit-web-stub/1\nx']) assert.equal(stubPath(enc(none)), null, JSON.stringify(none));
});

test('the signature changes with a file, its time or its size, not with the order the folder is listed in', async () => {
  const disk = fakeDisk({ 'a.md': 'a', 'b.md': 'b', 'c.txt': 'c' });
  const look = async () => signatureOf(await folderStamps(disk.root, SELECT));
  const first = await look();
  assert.equal(await look(), first);
  const children = disk.root.__node.children;
  const [a, b, c] = [...children];
  children.clear();
  for (const [name, node] of [c, b, a]) children.set(name, node);
  assert.equal(await look(), first);
  disk.write('c.txt', 'not read');
  assert.equal(await look(), first);
  disk.touch('a.md');
  const touched = await look();
  assert.notEqual(touched, first);
  disk.remove('b.md');
  assert.notEqual(await look(), touched);
  disk.failOn = (op) => op === 'getFile';
  assert.equal((await folderStamps(disk.root, SELECT)).get('a.md'), 'unreadable');
});

test('one file is read by its exact path, with a limit, and never outside of the folder', async () => {
  const disk = fakeDisk({ 'a/b.txt': 'aä€', 'c.md': 'c' });
  const at = (...args) => readFileAt(disk.root, ...args);
  assert.equal(dec((await at('a/b.txt', 100)).bytes), 'aä€');
  for (const missing of ['a', 'a/B.txt', 'a/b.txt/x', 'x', '', '../c.md', 'a/../c.md', '/c.md', 'a\\b.txt']) assert.equal(await at(missing, 100), 'missing', missing);
  assert.equal(await at('a/b.txt', 5), 'too_large');
  assert.deepEqual(await at('a/b.txt', 5, true), { bytes: enc('aä'), truncated: true });
});

test('an entry with a hostile name is not found by it either', async () => {
  const file = { kind: 'file', name: '..', getFile: async () => ({ size: 1, arrayBuffer: async () => new ArrayBuffer(1) }) };
  const root = { kind: 'directory', name: 'r', async *values() { yield file; } };
  assert.equal(await readFileAt(root, '..', 100), 'missing');
});

test('a cut character goes, a text that is no UTF-8 stays', () => {
  const euro = enc('x€');
  assert.deepEqual(cutAtCharacter(euro), euro);
  assert.deepEqual(cutAtCharacter(euro.subarray(0, 3)), enc('x'));
  assert.deepEqual(cutAtCharacter(euro.subarray(0, 2)), enc('x'));
  assert.deepEqual(cutAtCharacter(enc('x😀').subarray(0, 4)), enc('x'));
  for (const raw of [[0x78, 0xff], [0xe4, 0x78, 0xe2, 0x82], [0x78, 0x80], []]) assert.deepEqual([...cutAtCharacter(new Uint8Array(raw))], raw);
});

test('a file named __proto__ is a file like any other', () => {
  const record = filesRecord([['__proto__', enc('x')], ['a', enc('y')]]);
  assert.deepEqual(Object.keys(record), ['__proto__', 'a']);
  assert.equal(Object.getPrototypeOf(record), null);
  assert.deepEqual(Object.keys(structuredClone(record)), ['__proto__', 'a']);
});

test('a path that leaves the root is refused by the mount, and what is loaded stays', () => {
  const fs = memfs();
  const m = new FolderMount(fs, '/v');
  m.load(new Map([['a.md', enc('a')]]));
  for (const bad of ['../x.md', 'a/../../x.md', '/x.md', '', 'a//b']) {
    assert.throws(() => m.load(new Map([['ok.md', enc('x')], [bad, enc('x')]])), /not a plain path/, bad);
  }
  assert.equal(dec(m.read('a.md')), 'a');
  assert.deepEqual([...fs.files.keys()], ['/v/a.md']);
});
