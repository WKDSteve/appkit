// The write-back of a web variant against a fake folder: what is written, and above all what is NOT written when the
// folder is not what the page read. The cases are those of tasks-desktop's ui/web/write-back.test.mjs.
//
//   node --test test/write-back.test.mjs        (from web-kit/)

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainDir, readFolder, stubOf } from '../src/folder-files.js';
import { makeBaseline, refusalOfPath, sha256Hex, writeBack as writeBackWith } from '../src/write-back.js';
import { fakeDisk } from './fake-folder.mjs';

const enc = (s) => new TextEncoder().encode(s);

/** What the app of these tests reads: text files anywhere, one named file at the root, `assets/` whole and as stubs. */
const SELECT = {
  dir: (path) => (path.endsWith('/assets') ? 'all' : plainDir(path)),
  file: (path) => path.toLowerCase().endsWith('.md') || path === 'areas.json',
  stub: (path) => path.includes('/assets/') && !path.toLowerCase().endsWith('.md'),
};
const writeBack = (input) => writeBackWith({ select: SELECT, ...input });

const VAULT = {
  'A/ROADMAP/tasks/a.md': 'task a',
  'A/ROADMAP/tasks/b.md': 'task b',
  'A/ROADMAP/tasks/c.md': 'task c',
  'A/Backlog/README.md': 'backlog',
  'areas.json': '{}',
};

/** A disk with the vault on it, read the way the page reads it, and the baseline from that. */
async function opened(tree = VAULT, options = {}) {
  const disk = fakeDisk(tree, options);
  const vault = await readFolder(disk.root, SELECT);
  return { disk, baseline: await makeBaseline(vault), vault };
}

const changes = (part = {}) => ({ added: [], modified: [], removed: [], removedDirs: [], ...part });
const filesOf = (record) => new Map(Object.entries(record).map(([p, t]) => [p, enc(t)]));
const mutating = (log) => log.filter((entry) => /^(make|create|write|close|remove|move) /.test(entry));

test('a change is written: new file in a new folder, changed file, removed file; the baseline moves on', async () => {
  const { disk, baseline } = await opened();
  const before = baseline.get('A/ROADMAP/tasks/a.md');
  const result = await writeBack({
    root: disk.root,
    baseline,
    changes: changes({ added: ['A/Backlog/FEATURES/done.md'], modified: ['A/ROADMAP/tasks/a.md'], removed: ['A/ROADMAP/tasks/b.md'] }),
    files: filesOf({ 'A/Backlog/FEATURES/done.md': 'finished', 'A/ROADMAP/tasks/a.md': 'task a, changed' }),
  });
  assert.equal(result.status, 'written', JSON.stringify(result));
  assert.deepEqual(result.written, ['A/Backlog/FEATURES/done.md', 'A/ROADMAP/tasks/a.md']);
  assert.deepEqual(result.removed, ['A/ROADMAP/tasks/b.md']);
  assert.equal(disk.read('A/Backlog/FEATURES/done.md'), 'finished');
  assert.equal(disk.read('A/ROADMAP/tasks/a.md'), 'task a, changed');
  assert.equal(disk.read('A/ROADMAP/tasks/b.md'), undefined);
  assert.equal(disk.read('A/ROADMAP/tasks/c.md'), 'task c', 'a file the change does not name is not touched');
  // the baseline is what is on disk now
  assert.equal(baseline.has('A/ROADMAP/tasks/b.md'), false);
  const a = baseline.get('A/ROADMAP/tasks/a.md');
  assert.equal(a.digest, await sha256Hex(enc('task a, changed')));
  assert.notEqual(a.digest, before.digest);
  assert.notEqual(a.lastModified, before.lastModified, 'the time of the write is the new state');
  assert.equal(baseline.get('A/Backlog/FEATURES/done.md').size, 8);
});

test('a second write on the same file works with the baseline the first one left', async () => {
  const { disk, baseline } = await opened();
  const base = { root: disk.root, baseline };
  const first = await writeBack({ ...base, changes: changes({ modified: ['A/ROADMAP/tasks/a.md'] }), files: filesOf({ 'A/ROADMAP/tasks/a.md': 'one' }) });
  assert.equal(first.status, 'written');
  const second = await writeBack({ ...base, changes: changes({ modified: ['A/ROADMAP/tasks/a.md'] }), files: filesOf({ 'A/ROADMAP/tasks/a.md': 'two' }) });
  assert.equal(second.status, 'written', 'the page\'s own write is no foreign change');
  assert.equal(disk.read('A/ROADMAP/tasks/a.md'), 'two');
});

test('a file that was changed on disk is a conflict: nothing is written, not even the files that were fine', async () => {
  const { disk, baseline } = await opened();
  disk.write('A/ROADMAP/tasks/a.md', 'edited in an editor');
  const snapshot = disk.snapshot();
  const logged = disk.log.length;
  const result = await writeBack({
    root: disk.root,
    baseline,
    changes: changes({ added: ['A/new.md'], modified: ['A/ROADMAP/tasks/a.md', 'A/ROADMAP/tasks/c.md'], removed: ['A/ROADMAP/tasks/b.md'] }),
    files: filesOf({ 'A/new.md': 'n', 'A/ROADMAP/tasks/a.md': 'mine', 'A/ROADMAP/tasks/c.md': 'mine too' }),
  });
  assert.equal(result.status, 'conflict');
  assert.deepEqual(result.conflicts, [{ path: 'A/ROADMAP/tasks/a.md', reason: 'changed' }]);
  assert.equal(disk.snapshot(), snapshot, 'the disk is as it was, the editor\'s text included');
  assert.deepEqual(mutating(disk.log.slice(logged)), [], 'no write, no creation, no removal was even tried');
  assert.equal(baseline.get('A/ROADMAP/tasks/a.md').size, 6, 'the baseline is the state that was read');
});

test('the same text with a newer time is a conflict too, and so is the same time with other text of the same size', async () => {
  const { disk, baseline } = await opened();
  disk.touch('A/ROADMAP/tasks/a.md');
  const touched = await writeBack({ root: disk.root, baseline, changes: changes({ modified: ['A/ROADMAP/tasks/a.md'] }), files: filesOf({ 'A/ROADMAP/tasks/a.md': 'x' }) });
  assert.deepEqual(touched.conflicts, [{ path: 'A/ROADMAP/tasks/a.md', reason: 'changed' }]);

  // the time kept, the bytes changed (a program that sets the time back): the digest is what tells
  const { disk: d2, baseline: b2 } = await opened();
  const was = b2.get('A/ROADMAP/tasks/b.md');
  d2.write('A/ROADMAP/tasks/b.md', 'task X');
  const node = d2.root.__node.children.get('A').children.get('ROADMAP').children.get('tasks').children.get('b.md');
  node.time = was.lastModified;
  const same = await writeBack({ root: d2.root, baseline: b2, changes: changes({ modified: ['A/ROADMAP/tasks/b.md'] }), files: filesOf({ 'A/ROADMAP/tasks/b.md': 'x' }) });
  assert.deepEqual(same.conflicts, [{ path: 'A/ROADMAP/tasks/b.md', reason: 'changed' }]);
  assert.equal(d2.read('A/ROADMAP/tasks/b.md'), 'task X');
});

test('a file that is gone from the disk is a conflict, to change it and to remove it', async () => {
  const { disk, baseline } = await opened();
  disk.remove('A/ROADMAP/tasks/a.md');
  disk.remove('A/ROADMAP/tasks/b.md');
  const snapshot = disk.snapshot();
  const result = await writeBack({
    root: disk.root,
    baseline,
    changes: changes({ modified: ['A/ROADMAP/tasks/a.md'], removed: ['A/ROADMAP/tasks/b.md'] }),
    files: filesOf({ 'A/ROADMAP/tasks/a.md': 'x' }),
  });
  assert.equal(result.status, 'conflict');
  assert.deepEqual(result.conflicts, [
    { path: 'A/ROADMAP/tasks/a.md', reason: 'removed' },
    { path: 'A/ROADMAP/tasks/b.md', reason: 'removed' },
  ]);
  assert.equal(disk.snapshot(), snapshot);
});

test('a file that was changed on disk is not removed', async () => {
  const { disk, baseline } = await opened();
  disk.write('A/ROADMAP/tasks/b.md', 'precious edit');
  const result = await writeBack({ root: disk.root, baseline, changes: changes({ removed: ['A/ROADMAP/tasks/b.md'] }), files: new Map() });
  assert.equal(result.status, 'conflict');
  assert.equal(disk.read('A/ROADMAP/tasks/b.md'), 'precious edit');
});

test('a new file on disk where the engine made one is a conflict, a folder in its place too', async () => {
  const { disk, baseline } = await opened();
  disk.write('A/ROADMAP/tasks/fresh.md', 'someone else made this');
  disk.mkdir('A/ROADMAP/tasks/sub.md');
  const snapshot = disk.snapshot();
  const result = await writeBack({
    root: disk.root,
    baseline,
    changes: changes({ added: ['A/ROADMAP/tasks/fresh.md', 'A/ROADMAP/tasks/sub.md', 'A/ok.md'] }),
    files: filesOf({ 'A/ROADMAP/tasks/fresh.md': 'mine', 'A/ROADMAP/tasks/sub.md': 'mine', 'A/ok.md': 'ok' }),
  });
  assert.equal(result.status, 'conflict');
  assert.deepEqual(result.conflicts.map((c) => `${c.path} ${c.reason}`), ['A/ROADMAP/tasks/fresh.md exists', 'A/ROADMAP/tasks/sub.md exists']);
  assert.equal(disk.snapshot(), snapshot);

  // a file where the engine needs a folder
  const { disk: d2, baseline: b2 } = await opened();
  d2.write('B', 'a file named like the area');
  const blocked = await writeBack({ root: d2.root, baseline: b2, changes: changes({ added: ['B/new.md'] }), files: filesOf({ 'B/new.md': 'x' }) });
  assert.equal(blocked.status, 'conflict');
  assert.equal(d2.read('B'), 'a file named like the area');
});

test('a failure in the middle takes back what was done: the disk is as before and the baseline is unchanged', async () => {
  const { disk, baseline } = await opened();
  const snapshot = disk.snapshot();
  const before = structuredClone([...baseline]);
  // the third write fails: new file, then a changed file, then the next changed file
  disk.failOn = (op, path) => op === 'close' && path === 'A/ROADMAP/tasks/c.md';
  const result = await writeBack({
    root: disk.root,
    baseline,
    changes: changes({ added: ['A/new/deep/x.md'], modified: ['A/ROADMAP/tasks/a.md', 'A/ROADMAP/tasks/c.md'], removed: ['A/ROADMAP/tasks/b.md'] }),
    files: filesOf({ 'A/new/deep/x.md': 'x', 'A/ROADMAP/tasks/a.md': 'a2', 'A/ROADMAP/tasks/c.md': 'c2' }),
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.undone, true, result.message);
  assert.match(result.message, /A\/ROADMAP\/tasks\/c\.md/);
  disk.failOn = null;
  assert.equal(disk.read('A/ROADMAP/tasks/a.md'), 'task a', 'the changed file has its old bytes');
  assert.equal(disk.read('A/ROADMAP/tasks/b.md'), 'task b', 'nothing was removed (removals come last)');
  assert.equal(disk.read('A/ROADMAP/tasks/c.md'), 'task c');
  assert.equal(disk.read('A/new/deep/x.md'), undefined, 'the new file is gone again');
  assert.deepEqual(disk.folders().filter((f) => f.startsWith('A/new')), [], 'and so are the folders made for it');
  assert.deepEqual([...baseline], before, 'the baseline was not touched');
  assert.equal(disk.snapshot(), snapshot, 'files and folders are exactly as they were');
});

test('a failure after a removal gives the removed file back', async () => {
  const { disk, baseline } = await opened();
  // the removal of b works, the removal of c fails
  disk.failOn = (op, path) => op === 'remove' && path === 'A/ROADMAP/tasks/c.md';
  const result = await writeBack({ root: disk.root, baseline, changes: changes({ removed: ['A/ROADMAP/tasks/b.md', 'A/ROADMAP/tasks/c.md'] }), files: new Map() });
  assert.equal(result.status, 'failed');
  assert.equal(result.undone, true);
  disk.failOn = null;
  assert.equal(disk.read('A/ROADMAP/tasks/b.md'), 'task b');
  assert.equal(disk.read('A/ROADMAP/tasks/c.md'), 'task c');
});

test('what cannot be taken back is told by name, and the baseline still is not claimed to be true', async () => {
  const { disk, baseline } = await opened();
  // a is written, then c fails; taking a back fails too
  disk.failOn = (op, path) => (op === 'close' && path === 'A/ROADMAP/tasks/c.md') || (op === 'close' && path === 'A/ROADMAP/tasks/a.md' && disk.read('A/ROADMAP/tasks/a.md') === 'a2');
  const result = await writeBack({
    root: disk.root,
    baseline,
    changes: changes({ modified: ['A/ROADMAP/tasks/a.md', 'A/ROADMAP/tasks/c.md'] }),
    files: filesOf({ 'A/ROADMAP/tasks/a.md': 'a2', 'A/ROADMAP/tasks/c.md': 'c2' }),
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.undone, false);
  assert.deepEqual(result.leftover, ['A/ROADMAP/tasks/a.md']);
  assert.match(result.message, /not taken back: A\/ROADMAP\/tasks\/a\.md/);
  assert.equal(baseline.get('A/ROADMAP/tasks/a.md').size, 6, 'the old entry stays; the caller reads the folder again');
});

test('a file that changes between the check and its turn is not overwritten, and what was written before it is taken back', async () => {
  const { disk, baseline } = await opened();
  // while the new file is being created, an editor saves c
  disk.failOn = (op, path) => {
    if (op === 'create' && path === 'A/0-first.md') disk.write('A/ROADMAP/tasks/c.md', 'edited meanwhile');
    return false;
  };
  const result = await writeBack({
    root: disk.root,
    baseline,
    changes: changes({ added: ['A/0-first.md'], modified: ['A/ROADMAP/tasks/c.md'] }),
    files: filesOf({ 'A/0-first.md': 'first', 'A/ROADMAP/tasks/c.md': 'mine' }),
  });
  disk.failOn = null;
  assert.equal(result.status, 'conflict', 'a foreign change found late is a conflict, as one found by the check: the person retries');
  assert.deepEqual(result.conflicts, [{ path: 'A/ROADMAP/tasks/c.md', reason: 'changed' }]);
  assert.match(result.message, /changed while writing, everything was taken back: A\/ROADMAP\/tasks\/c\.md \(changed\)/);
  assert.equal(disk.read('A/ROADMAP/tasks/c.md'), 'edited meanwhile', "the editor's text survives");
  assert.equal(disk.read('A/0-first.md'), undefined);
});

// While the first new file is made, an editor saves a file the change still has to touch, with a text of the same size
// (the size alone does not tell) or another size, and the time moves on either way.
for (const [label, foreign] of [
  ['another size', 'edited meanwhile'],
  ['the same size', 'task X'],
]) {
  const cases = [
    ['changed', { modified: ['A/ROADMAP/tasks/c.md'] }, {}],
    ['removed', { removed: ['A/ROADMAP/tasks/c.md'] }, {}],
    ['moved', { added: ['A/Backlog/TASKS/c.md'], removed: ['A/ROADMAP/tasks/c.md'] }, { 'A/Backlog/TASKS/c.md': 'task c' }],
  ];
  for (const [kind, part, extra] of cases) {
    test(`a file that is ${kind} by the change and saved by an editor with ${label} right before its turn survives, and nothing stays written`, async () => {
      const victim = 'A/ROADMAP/tasks/c.md';
      const { disk, baseline } = await opened();
      disk.failOn = (op, path) => {
        if (op === 'create' && path === 'A/0-first.md') disk.write(victim, foreign);
        return false;
      };
      const result = await writeBack({
        root: disk.root,
        baseline,
        changes: changes({ ...part, added: ['A/0-first.md', ...(part.added ?? [])] }),
        files: filesOf({ 'A/0-first.md': 'first', [victim]: 'mine', ...extra }),
      });
      disk.failOn = null;
      assert.equal(result.status, 'conflict', JSON.stringify(result));
      assert.deepEqual(result.conflicts, [{ path: victim, reason: 'changed' }]);
      assert.deepEqual(disk.files(), { ...VAULT, [victim]: foreign }, "only the editor's change is on the disk");
      assert.equal(disk.log.some((entry) => entry.startsWith('make A/Backlog/TASKS/c.md')), false, 'no copy of the changed file was made');
    });
  }
}

test('a file that is replaced by a folder right before its turn is a conflict too', async () => {
  const { disk, baseline } = await opened();
  disk.failOn = (op, path) => {
    if (op === 'create' && path === 'A/0-first.md') {
      disk.remove('A/ROADMAP/tasks/c.md');
      disk.mkdir('A/ROADMAP/tasks/c.md');
    }
    return false;
  };
  const result = await writeBack({
    root: disk.root,
    baseline,
    changes: changes({ added: ['A/0-first.md'], modified: ['A/ROADMAP/tasks/c.md'] }),
    files: filesOf({ 'A/0-first.md': 'first', 'A/ROADMAP/tasks/c.md': 'mine' }),
  });
  disk.failOn = null;
  assert.equal(result.status, 'conflict', JSON.stringify(result));
  assert.equal(disk.read('A/0-first.md'), undefined);
  assert.ok(disk.folders().includes('A/ROADMAP/tasks/c.md'));
});

// The check saw nothing at the place of a new file; before it is made, someone makes a file (or a folder) there.
for (const [label, make] of [
  ['file', (disk, path) => disk.write(path, 'someone else made this')],
  ['folder', (disk, path) => disk.mkdir(path)],
]) {
  test(`a new file is not made over a ${label} that appeared after the check, and the file made before it is taken back`, async () => {
    const { disk, baseline } = await opened();
    disk.failOn = (op, path) => {
      if (op === 'create' && path === 'A/0-first.md') make(disk, 'A/z-second.md');
      return false;
    };
    const result = await writeBack({
      root: disk.root,
      baseline,
      changes: changes({ added: ['A/0-first.md', 'A/z-second.md'] }),
      files: filesOf({ 'A/0-first.md': 'first', 'A/z-second.md': 'mine' }),
    });
    disk.failOn = null;
    assert.equal(result.status, 'conflict', JSON.stringify(result));
    assert.deepEqual(result.conflicts, [{ path: 'A/z-second.md', reason: 'exists' }]);
    assert.equal(disk.read('A/0-first.md'), undefined);
    if (label === 'file') assert.equal(disk.read('A/z-second.md'), 'someone else made this', 'the foreign file is neither replaced nor removed');
    else assert.ok(disk.folders().includes('A/z-second.md'));
  });
}

test('the name a file is moved to is looked at once more right before the move', async () => {
  const { disk, baseline } = await opened();
  disk.failOn = (op, path) => {
    if (op === 'create' && path === 'A/0-first.md') disk.write('A/Backlog/TASKS/b.md', 'someone else made this');
    return false;
  };
  const result = await writeBack({
    root: disk.root,
    baseline,
    changes: changes({ added: ['A/0-first.md', 'A/Backlog/TASKS/b.md'], removed: ['A/ROADMAP/tasks/b.md'] }),
    files: filesOf({ 'A/0-first.md': 'first', 'A/Backlog/TASKS/b.md': 'task b' }),
  });
  disk.failOn = null;
  assert.equal(result.status, 'conflict', JSON.stringify(result));
  assert.equal(disk.read('A/Backlog/TASKS/b.md'), 'someone else made this');
  assert.equal(disk.read('A/ROADMAP/tasks/b.md'), 'task b');
});

test('when the move fails and someone made the target meanwhile, the copy is not made over it', async () => {
  const { disk, baseline } = await opened();
  disk.failOn = (op) => {
    if (op !== 'move') return false;
    disk.write('A/Backlog/TASKS/b.md', 'someone else made this');
    return true;
  };
  const result = await writeBack({
    root: disk.root,
    baseline,
    changes: changes({ added: ['A/Backlog/TASKS/b.md'], removed: ['A/ROADMAP/tasks/b.md'] }),
    files: filesOf({ 'A/Backlog/TASKS/b.md': 'task b' }),
  });
  disk.failOn = null;
  assert.equal(result.status, 'conflict', JSON.stringify(result));
  assert.deepEqual(result.conflicts, [{ path: 'A/Backlog/TASKS/b.md', reason: 'exists' }]);
  assert.equal(disk.read('A/Backlog/TASKS/b.md'), 'someone else made this');
  assert.equal(disk.read('A/ROADMAP/tasks/b.md'), 'task b');
});

test('taking back a changed file leaves it alone when an editor saved it after our write', async () => {
  const { disk, baseline } = await opened();
  // a is written; then the write of c fails, and while it does an editor saves a
  disk.failOn = (op, path) => {
    if (op === 'close' && path === 'A/ROADMAP/tasks/c.md') {
      disk.write('A/ROADMAP/tasks/a.md', 'editor text');
      return true;
    }
    return false;
  };
  const result = await writeBack({
    root: disk.root,
    baseline,
    changes: changes({ modified: ['A/ROADMAP/tasks/a.md', 'A/ROADMAP/tasks/c.md'] }),
    files: filesOf({ 'A/ROADMAP/tasks/a.md': 'a2', 'A/ROADMAP/tasks/c.md': 'c2' }),
  });
  disk.failOn = null;
  assert.equal(result.status, 'failed');
  assert.equal(result.undone, false);
  assert.deepEqual(result.leftover, ['A/ROADMAP/tasks/a.md']);
  assert.equal(disk.read('A/ROADMAP/tasks/a.md'), 'editor text', "the old bytes were not given back over the editor's");
  assert.equal(disk.read('A/ROADMAP/tasks/c.md'), 'task c');
});

/** Make operation `op` on `path` fail, after `meanwhile` was done to the disk by somebody else. */
function failAt(disk, op, path, meanwhile = () => {}) {
  let done = false;
  disk.failOn = (o, p) => {
    if (done || o !== op || p !== path) return false;
    done = true;
    meanwhile();
    return true;
  };
}

const NEW = 'A/ROADMAP/tasks/new.md';
const [A, B, C] = ['a', 'b', 'c'].map((name) => `A/ROADMAP/tasks/${name}.md`);

test('taking back a new file leaves it alone when somebody saved it since, also when they emptied it', async () => {
  for (const text of ['edited by hand', '']) {
    const { disk, baseline } = await opened();
    failAt(disk, 'create', A, () => disk.write(NEW, text));
    const result = await writeBack({ root: disk.root, baseline, changes: changes({ added: [NEW], modified: [A] }), files: filesOf({ [NEW]: 'mine', [A]: 'x' }) });
    assert.deepEqual([result.status, result.undone, result.leftover], ['failed', false, [NEW]], JSON.stringify(result));
    assert.deepEqual(disk.files(), { ...VAULT, [NEW]: text });
  }
});

test('a new file somebody removed since needs no taking back', async () => {
  const { disk, baseline } = await opened();
  failAt(disk, 'create', A, () => disk.remove(NEW));
  const result = await writeBack({ root: disk.root, baseline, changes: changes({ added: [NEW], modified: [A] }), files: filesOf({ [NEW]: 'mine', [A]: 'x' }) });
  assert.deepEqual([result.status, result.undone], ['failed', true], JSON.stringify(result));
  assert.deepEqual(disk.files(), VAULT);
});

test('a new file whose write fails is removed, unless somebody wrote into it', async () => {
  for (const op of ['create', 'write', 'close']) {
    const { disk, baseline } = await opened();
    const run = () => writeBack({ root: disk.root, baseline, changes: changes({ added: [NEW] }), files: filesOf({ [NEW]: 'mine' }) });
    failAt(disk, op, NEW);
    const result = await run();
    assert.deepEqual([result.status, result.undone], ['failed', true], JSON.stringify(result));
    assert.deepEqual(disk.files(), VAULT);
    failAt(disk, op, NEW, () => disk.write(NEW, 'theirs'));
    assert.deepEqual((await run()).leftover, [NEW]);
    assert.deepEqual(disk.files(), { ...VAULT, [NEW]: 'theirs' });
  }
});

test('taking back a move loses neither an edit under the new name nor a file made under the old one', async () => {
  const { [A]: old, ...rest } = VAULT;
  for (const [place, expected] of [
    [NEW, { ...rest, [NEW]: 'theirs' }],
    [A, { ...rest, [NEW]: old, [A]: 'theirs' }],
  ]) {
    const { disk, baseline } = await opened();
    failAt(disk, 'create', B, () => disk.write(place, 'theirs'));
    const result = await writeBack({ root: disk.root, baseline, changes: changes({ added: [NEW], modified: [B], removed: [A] }), files: filesOf({ [NEW]: old, [B]: 'x' }) });
    assert.deepEqual([result.status, result.undone, result.leftover], ['failed', false, [NEW]], JSON.stringify(result));
    assert.deepEqual(disk.files(), expected);
  }
});

test('taking back a removal does not write over a file made there since', async () => {
  const { disk, baseline } = await opened();
  failAt(disk, 'remove', C, () => disk.write(B, 'theirs'));
  const result = await writeBack({ root: disk.root, baseline, changes: changes({ removed: [B, C] }), files: new Map() });
  assert.deepEqual([result.status, result.undone, result.leftover], ['failed', false, [B]], JSON.stringify(result));
  assert.deepEqual(disk.files(), { ...VAULT, [B]: 'theirs' });
  // the very file that was there is no loss, and no leftover
  const again = await opened();
  failAt(again.disk, 'remove', C, () => again.disk.write(B, VAULT[B]));
  const same = await writeBack({ root: again.disk.root, baseline: again.baseline, changes: changes({ removed: [B, C] }), files: new Map() });
  assert.deepEqual([same.status, same.undone], ['failed', true], JSON.stringify(same));
});

test('the read-back after the write finds a file that does not hold what was written and does not claim success', async () => {
  const { disk, baseline } = await opened();
  let written = false;
  disk.failOn = (op, path) => {
    if (op === 'close' && path === 'A/ROADMAP/tasks/a.md') written = true;
    // the first look at a.md after its write is the read-back: someone else wrote in between
    if (op === 'getFile' && path === 'A/ROADMAP/tasks/a.md' && written) {
      written = false;
      disk.write('A/ROADMAP/tasks/a.md', 'foreign');
    }
    return false;
  };
  const result = await writeBack({ root: disk.root, baseline, changes: changes({ modified: ['A/ROADMAP/tasks/a.md'] }), files: filesOf({ 'A/ROADMAP/tasks/a.md': 'mine' }) });
  disk.failOn = null;
  assert.equal(result.status, 'failed');
  assert.equal(result.undone, false);
  assert.deepEqual(result.leftover, ['A/ROADMAP/tasks/a.md']);
  assert.equal(disk.read('A/ROADMAP/tasks/a.md'), 'foreign', 'the foreign write is not given back');
  assert.equal(baseline.get('A/ROADMAP/tasks/a.md').size, 6);
});

test('a foreign write of the same size between our write and the read-back is not taken for ours', async () => {
  const { disk, baseline } = await opened();
  let written = false;
  disk.failOn = (op, path) => {
    if (op === 'close' && path === 'A/ROADMAP/tasks/a.md') written = true;
    if (op === 'getFile' && path === 'A/ROADMAP/tasks/a.md' && written) {
      written = false;
      disk.write('A/ROADMAP/tasks/a.md', 'MINE');
    }
    return false;
  };
  const result = await writeBack({ root: disk.root, baseline, changes: changes({ modified: ['A/ROADMAP/tasks/a.md'] }), files: filesOf({ 'A/ROADMAP/tasks/a.md': 'mine' }) });
  disk.failOn = null;
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.leftover, ['A/ROADMAP/tasks/a.md']);
  assert.equal(disk.read('A/ROADMAP/tasks/a.md'), 'MINE');
  assert.equal(baseline.get('A/ROADMAP/tasks/a.md').size, 6, 'the baseline does not claim the file holds what we wrote');
});

test('hostile or unplain paths are refused before anything is written', async () => {
  const bad = [
    '../escape.md',
    'a/../../escape.md',
    '/abs.md',
    'a//b.md',
    'a\\b.md',
    'a/\0b.md',
    '.git/hooks/x.md',
    'A/.hidden/x.md',
    'node_modules/x.md',
    'notes.txt',
    'A/script.sh',
    'sub/areas.json',
    '',
    '..',
    'A/' + 'x'.repeat(300) + '.md',
  ];
  for (const path of bad) {
    const { disk, baseline } = await opened();
    const snapshot = disk.snapshot();
    const logged = disk.log.length;
    for (const kind of ['added', 'modified', 'removed']) {
      const result = await writeBack({ root: disk.root, baseline, changes: changes({ [kind]: [path] }), files: filesOf({ [path]: 'x' }) });
      assert.equal(result.status, 'refused', `${kind} ${JSON.stringify(path)}`);
    }
    assert.equal(disk.snapshot(), snapshot, JSON.stringify(path));
    assert.deepEqual(mutating(disk.log.slice(logged)), [], JSON.stringify(path));
  }
  // and the reasons are the same function the tests above rely on
  assert.equal(refusalOfPath(SELECT, 'A/ROADMAP/tasks/x.md'), null);
  assert.equal(refusalOfPath(SELECT, 'areas.json'), null);
  assert.equal(refusalOfPath(SELECT, 'A/x/assets/deep/er.png'), null, 'everything below a folder that is taken whole');
  assert.match(refusalOfPath(SELECT, 'A/x/assets/.git/er.png'), /not a place/);
  assert.match(refusalOfPath(SELECT, 'A/.git/x.md'), /not a place/);
  assert.match(refusalOfPath(SELECT, 'a/../b.md'), /not a plain path/);
});

test('a path named twice, a file never read and a missing byte list are refused', async () => {
  const { disk, baseline } = await opened();
  const snapshot = disk.snapshot();
  const twice = await writeBack({ root: disk.root, baseline, changes: changes({ modified: ['A/ROADMAP/tasks/a.md'], removed: ['A/ROADMAP/tasks/a.md'] }), files: filesOf({ 'A/ROADMAP/tasks/a.md': 'x' }) });
  assert.equal(twice.status, 'refused');
  const unread = await writeBack({ root: disk.root, baseline, changes: changes({ modified: ['A/never-read.md'] }), files: filesOf({ 'A/never-read.md': 'x' }) });
  assert.equal(unread.status, 'refused');
  const nobytes = await writeBack({ root: disk.root, baseline, changes: changes({ modified: ['A/ROADMAP/tasks/a.md'] }), files: new Map() });
  assert.equal(nobytes.status, 'refused');
  assert.equal(disk.snapshot(), snapshot);
  // these are faults of the list of changes, not places the person may not write
  assert.deepEqual([twice.internal, unread.internal, nobytes.internal], [true, true, true]);
  const outside = await writeBack({ root: disk.root, baseline, changes: changes({ added: ['.git/x.md'] }), files: filesOf({ '.git/x.md': 'x' }) });
  assert.equal(outside.status, 'refused');
  assert.notEqual(outside.internal, true);
});

test('a file the engine renamed is moved when the browser can, and copied and deleted when it cannot', async () => {
  for (const noMove of [false, true]) {
    const { disk, baseline } = await opened(VAULT, { noMove });
    const result = await writeBack({
      root: disk.root,
      baseline,
      changes: changes({ added: ['A/Backlog/TASKS/b.md'], removed: ['A/ROADMAP/tasks/b.md'] }),
      files: filesOf({ 'A/Backlog/TASKS/b.md': 'task b' }),
    });
    assert.equal(result.status, 'written', JSON.stringify(result));
    assert.equal(disk.read('A/ROADMAP/tasks/b.md'), undefined);
    assert.equal(disk.read('A/Backlog/TASKS/b.md'), 'task b');
    assert.equal(disk.log.some((entry) => entry.startsWith('move ')), !noMove, noMove ? 'no move without the method' : 'moved');
    assert.equal(baseline.has('A/ROADMAP/tasks/b.md'), false);
    assert.equal(baseline.get('A/Backlog/TASKS/b.md').digest, await sha256Hex(enc('task b')));
  }
});

test('a move that fails falls back to copy and delete; a failure after a move puts the file back', async () => {
  const { disk, baseline } = await opened();
  disk.failOn = (op) => op === 'move';
  const fell = await writeBack({
    root: disk.root,
    baseline,
    changes: changes({ added: ['A/Backlog/TASKS/b.md'], removed: ['A/ROADMAP/tasks/b.md'] }),
    files: filesOf({ 'A/Backlog/TASKS/b.md': 'task b' }),
  });
  assert.equal(fell.status, 'written', JSON.stringify(fell));
  assert.equal(disk.read('A/Backlog/TASKS/b.md'), 'task b');
  assert.equal(disk.read('A/ROADMAP/tasks/b.md'), undefined);

  const { disk: d2, baseline: b2 } = await opened();
  // b is moved; then the change of c fails
  d2.failOn = (op, path) => op === 'close' && path === 'A/ROADMAP/tasks/c.md';
  const failed = await writeBack({
    root: d2.root,
    baseline: b2,
    changes: changes({ added: ['A/Backlog/TASKS/b.md'], modified: ['A/ROADMAP/tasks/c.md'], removed: ['A/ROADMAP/tasks/b.md'] }),
    files: filesOf({ 'A/Backlog/TASKS/b.md': 'task b', 'A/ROADMAP/tasks/c.md': 'c2' }),
  });
  d2.failOn = null;
  assert.equal(failed.status, 'failed');
  assert.equal(failed.undone, true);
  assert.equal(d2.read('A/ROADMAP/tasks/b.md'), 'task b', 'the moved file is back');
  assert.equal(d2.read('A/Backlog/TASKS/b.md'), undefined);
  assert.equal(d2.read('A/ROADMAP/tasks/c.md'), 'task c');
});

test('a folder the engine moved away is removed when it is empty, and refused while it holds files this page never saw', async () => {
  const tree = {
    'A/ROADMAP/tasks/fold/fold.md': 'folder task',
    'A/ROADMAP/tasks/fold/notes/more.md': 'more',
    'A/ROADMAP/tasks/other.md': 'other',
  };
  const done = changes({
    added: ['A/Backlog/fold/fold.md', 'A/Backlog/fold/notes/more.md'],
    removed: ['A/ROADMAP/tasks/fold/fold.md', 'A/ROADMAP/tasks/fold/notes/more.md'],
    removedDirs: ['A/ROADMAP/tasks/fold', 'A/ROADMAP/tasks/fold/notes'],
  });
  const files = filesOf({ 'A/Backlog/fold/fold.md': 'folder task, done', 'A/Backlog/fold/notes/more.md': 'more' });

  const { disk, baseline } = await opened(tree);
  const ok = await writeBack({ root: disk.root, baseline, changes: done, files });
  assert.equal(ok.status, 'written', JSON.stringify(ok));
  assert.deepEqual(disk.folders().filter((f) => f.startsWith('A/ROADMAP/tasks/fold')), [], 'the empty folder is gone');
  assert.equal(disk.read('A/Backlog/fold/notes/more.md'), 'more');
  assert.equal(disk.read('A/ROADMAP/tasks/other.md'), 'other');

  // the folder holds an image the page never read: moving the .md files alone would strand it
  const { disk: d2, baseline: b2 } = await opened(tree);
  d2.write('A/ROADMAP/tasks/fold/pics/shot.png', 'PNG-bytes');
  const snapshot = d2.snapshot();
  const refused = await writeBack({ root: d2.root, baseline: b2, changes: done, files });
  assert.equal(refused.status, 'refused');
  assert.match(refused.message, /pics\/shot\.png/);
  assert.equal(d2.snapshot(), snapshot, 'nothing was written');

  // a hidden file does not hold the folder back, and the folder stays because it is not empty
  const { disk: d3, baseline: b3 } = await opened(tree);
  d3.write('A/ROADMAP/tasks/fold/.gitkeep', '');
  const kept = await writeBack({ root: d3.root, baseline: b3, changes: done, files });
  assert.equal(kept.status, 'written');
  assert.equal(d3.read('A/ROADMAP/tasks/fold/.gitkeep'), '');
  assert.equal(d3.read('A/ROADMAP/tasks/fold/fold.md'), undefined);
});

test('a folder that is only emptied by the change, not removed by the engine, stays', async () => {
  const { disk, baseline } = await opened();
  const result = await writeBack({
    root: disk.root,
    baseline,
    changes: changes({ removed: ['A/ROADMAP/tasks/a.md', 'A/ROADMAP/tasks/b.md', 'A/ROADMAP/tasks/c.md'] }),
    files: new Map(),
  });
  assert.equal(result.status, 'written');
  assert.ok(disk.folders().includes('A/ROADMAP/tasks'));
});

test('an empty change list writes nothing and succeeds', async () => {
  const { disk, baseline } = await opened();
  const snapshot = disk.snapshot();
  const result = await writeBack({ root: disk.root, baseline, changes: changes(), files: new Map() });
  assert.deepEqual(result, { status: 'written', written: [], removed: [] });
  assert.equal(disk.snapshot(), snapshot);
});

test('a handle that throws is a failed result, never an exception', async () => {
  const { disk, baseline } = await opened();
  disk.failOn = (op) => op === 'getFile';
  const result = await writeBack({ root: disk.root, baseline, changes: changes({ modified: ['A/ROADMAP/tasks/a.md'] }), files: filesOf({ 'A/ROADMAP/tasks/a.md': 'x' }) });
  assert.equal(result.status, 'failed');
  assert.equal(result.undone, true, 'before the first write there is nothing to take back');
  assert.deepEqual(mutating(disk.log), []);
});

test('the files are written in a fixed order, sorted by path: new ones, changed ones, removals last', async () => {
  const { disk, baseline } = await opened({ ...VAULT, 'A/ROADMAP/tasks/d.md': 'task d' });
  disk.log.length = 0;
  const result = await writeBack({
    root: disk.root,
    baseline,
    // given in no order: the engine's list is a set
    changes: changes({
      added: ['B/z.md', 'A/y.md', 'B/a.md'],
      modified: ['A/ROADMAP/tasks/c.md', 'A/ROADMAP/tasks/a.md'],
      removed: ['A/ROADMAP/tasks/d.md', 'A/ROADMAP/tasks/b.md'],
    }),
    files: filesOf({ 'B/z.md': 'z', 'A/y.md': 'y', 'B/a.md': 'a', 'A/ROADMAP/tasks/c.md': 'c2', 'A/ROADMAP/tasks/a.md': 'a2' }),
  });
  assert.equal(result.status, 'written', JSON.stringify(result));
  const order = mutating(disk.log)
    .filter((entry) => /^(close|remove) /.test(entry))
    .map((entry) => entry.replace(/^close /, 'w ').replace(/^remove /, 'r '));
  assert.deepEqual(order, [
    'w A/y.md',
    'w B/a.md',
    'w B/z.md',
    'w A/ROADMAP/tasks/a.md',
    'w A/ROADMAP/tasks/c.md',
    'r A/ROADMAP/tasks/b.md',
    'r A/ROADMAP/tasks/d.md',
  ]);
});

// -- what is new here -----------------------------------------------------------------------------------------------------

test('a new file or folder with a name Windows takes for a device, or changes, is refused before anything is written', async () => {
  const bad = [
    'nul.md', 'NUL.md', 'A/con.md', 'A/Con .md', 'A/aux.tar.md', 'A/com1.md', 'A/COM9.md', 'A/lpt0.md', 'A/com\u00b9.md', 'A/conout$.md',
    'prn/x.md', 'A/aux/x.md', 'A/folder./x.md', 'A/folder /x.md', 'A/x:y.md', 'A/x.md:stream.md', 'A/a?.md', 'A/a*.md', 'A/a|b.md', 'A/"a".md', 'A/<a>.md',
    'A/tab\t.md', 'A/line\n.md', 'A/x/assets/nul', 'A/x/assets/shot.png.', 'A/x/assets/shot.png ',
  ];
  for (const path of bad) {
    const { disk, baseline } = await opened();
    const snapshot = disk.snapshot();
    const result = await writeBack({ root: disk.root, baseline, changes: changes({ added: [path] }), files: filesOf({ [path]: 'x' }) });
    assert.equal(result.status, 'refused', JSON.stringify(path));
    assert.match(result.message, /not every system can hold/, JSON.stringify(path));
    assert.equal(disk.snapshot(), snapshot);
  }
  for (const path of ['A/console.md', 'A/com10.md', 'A/com.md', 'A/lpt.md', 'A/a.con.md', 'A/nul-x.md', 'A/.hidden.md', 'A/ä ö.md', 'A/x (1).md']) {
    const { disk, baseline } = await opened();
    const result = await writeBack({ root: disk.root, baseline, changes: changes({ added: [path] }), files: filesOf({ [path]: 'x' }) });
    assert.equal(result.status, 'written', path);
  }
});

test('a file that is there under such a name (a folder of another system) can still be changed and removed', async () => {
  const { disk, baseline } = await opened({ 'A/what?.md': 'q', 'A/a:b.md': 'c' });
  const result = await writeBack({ root: disk.root, baseline, changes: changes({ modified: ['A/what?.md'], removed: ['A/a:b.md'] }), files: filesOf({ 'A/what?.md': 'q2' }) });
  assert.equal(result.status, 'written', JSON.stringify(result));
  assert.deepEqual(disk.files(), { 'A/what?.md': 'q2' });
});

test('a file that is moved keeps a name its disk holds already, a new name beside it is still refused', async () => {
  const from = 'A/tasks/x: y/x: 1.md';
  const run = async (added) => {
    const { disk, baseline } = await opened({ [from]: 'text' });
    const files = filesOf(Object.fromEntries(added.map((path) => [path, 'text'])));
    return { disk, result: await writeBack({ root: disk.root, baseline, changes: changes({ added, removed: [from] }), files }) };
  };
  const moved = await run(['A/done/x: y/x: 1.md']);
  assert.equal(moved.result.status, 'written', JSON.stringify(moved.result));
  assert.deepEqual(moved.disk.files(), { 'A/done/x: y/x: 1.md': 'text' });
  const renamed = await run(['A/done/x: y/x: 2.md']);
  assert.equal(renamed.result.status, 'refused', JSON.stringify(renamed.result));
  assert.deepEqual(renamed.disk.files(), { [from]: 'text' });
});

test('a new file may go into a folder that is there, whatever its name; a new folder or file of such a name is refused', async () => {
  const tree = { 'A/Fall: 1/deep/a.md': 'a', 'A/b: 1.md': 'b' };
  for (const [path, status] of [
    ['A/Fall: 1/new.md', 'written'],
    ['A/Fall: 1/deep/new.md', 'written'],
    ['A/Fall: 1/x: 2.md', 'refused'],
    ['A/Fall: 1/Teil: 2/new.md', 'refused'],
    ['B/Fall: 1/new.md', 'refused'], // the same name in another place is a new folder
    ['A/b: 1.md/new.md', 'refused'], // a file of that name is no folder
  ]) {
    const { disk, baseline } = await opened(tree);
    const result = await writeBack({ root: disk.root, baseline, changes: changes({ added: [path] }), files: filesOf({ [path]: 'x' }) });
    assert.equal(result.status, status, `${path}: ${JSON.stringify(result)}`);
    assert.deepEqual(disk.files(), status === 'written' ? { ...tree, [path]: 'x' } : tree);
  }
});

test('a file that would be larger than the page reads is refused, at the limit it is written', async () => {
  const { disk, baseline } = await opened();
  const add = (size) => writeBack({ root: disk.root, baseline, maxFileBytes: 10, changes: changes({ added: ['A/n.md'] }), files: new Map([['A/n.md', new Uint8Array(size)]]) });
  const large = await add(11);
  assert.equal(large.status, 'refused');
  assert.match(large.message, /A\/n\.md would be larger than this page reads \(10 bytes\)/);
  assert.equal(disk.read('A/n.md'), undefined);
  assert.equal((await add(10)).status, 'written');
});

test('a folder outside of what the page reads is not removed', async () => {
  for (const dir of ['..', '../x', '', 'A//x', '.git', 'A/.git/x', 'node_modules']) {
    const { disk, baseline } = await opened();
    const result = await writeBack({ root: disk.root, baseline, changes: changes({ removedDirs: [dir] }), files: new Map() });
    assert.equal(result.status, 'refused', JSON.stringify(dir));
  }
});

test('without a selection nothing is written', async () => {
  for (const select of [undefined, null, {}, { dir: () => true }, { file: () => true }]) {
    const { disk, baseline } = await opened();
    const snapshot = disk.snapshot();
    const result = await writeBackWith({ root: disk.root, baseline, select, changes: changes({ added: ['A/n.md'] }), files: filesOf({ 'A/n.md': 'x' }) });
    assert.equal(result.status, 'failed');
    assert.equal(result.undone, true);
    assert.match(result.message, /needs the functions dir\(path\) and file\(path\)/);
    assert.equal(disk.snapshot(), snapshot);
  }
});

test('the app refuses a change of its own before anything is written, also by an error', async () => {
  const { disk, baseline } = await opened();
  const snapshot = disk.snapshot();
  const input = { root: disk.root, baseline, changes: changes({ modified: ['areas.json'], removed: ['A/ROADMAP/tasks/a.md'] }), files: filesOf({ 'areas.json': '{ }' }) };
  let seen;
  const refused = await writeBack({ ...input, refuse: (change) => ((seen = change), 'not this one') });
  assert.deepEqual(refused, { status: 'refused', message: 'not this one' });
  assert.deepEqual([seen.added, seen.modified, seen.removed, seen.removedDirs], [[], ['areas.json'], ['A/ROADMAP/tasks/a.md'], []]);
  assert.equal(seen.baseline, baseline);
  assert.equal(seen.files.get('areas.json').byteLength, 3);
  const threw = await writeBack({
    ...input,
    refuse() {
      throw new Error('broken check');
    },
  });
  assert.equal(threw.status, 'failed');
  assert.equal(disk.snapshot(), snapshot);
  assert.equal((await writeBack({ ...input, refuse: () => null })).status, 'written');
});

// -- stubs: files the VM holds by name only ---------------------------------------------------------------------------------

const PIC = 'A/x/assets/pic.png';
const WITH_PIC = { ...VAULT, 'A/x/x.md': 'x', [PIC]: 'PNG-bytes' };

test('a stub that was moved or removed moves or removes the real file, and its bytes are never written', async () => {
  const { disk, baseline, vault } = await opened(WITH_PIC);
  assert.equal(baseline.get(PIC).stub, true);
  const stub = vault.files.get(PIC);
  const move = (from, to) => writeBack({ root: disk.root, baseline, changes: changes({ added: [to], removed: [from] }), files: new Map([[to, stub]]) });
  assert.equal((await move(PIC, 'A/y/assets/pic.png')).status, 'written');
  assert.equal(disk.read('A/y/assets/pic.png'), 'PNG-bytes');
  // once more in the same session: the stub still names the place it was read from
  assert.equal((await move('A/y/assets/pic.png', 'A/z/assets/pic.png')).status, 'written');
  assert.equal(disk.read('A/z/assets/pic.png'), 'PNG-bytes');
  const gone = await writeBack({ root: disk.root, baseline, changes: changes({ removed: ['A/z/assets/pic.png'] }), files: new Map() });
  assert.equal(gone.status, 'written');
  assert.deepEqual(disk.files(), { ...VAULT, 'A/x/x.md': 'x' });
  assert.equal(disk.log.some((entry) => entry.startsWith('write ')), false);
});

test('a stub is refused as content: changed, new without a file it stands for, or where the browser cannot move', async () => {
  const { disk, baseline } = await opened(WITH_PIC);
  const snapshot = disk.snapshot();
  const files = (path) => new Map([[path, stubOf(PIC)]]);
  const changed = await writeBack({ root: disk.root, baseline, changes: changes({ modified: ['A/x/x.md'] }), files: files('A/x/x.md') });
  assert.deepEqual([changed.status, changed.internal], ['refused', true]);
  const fresh = await writeBack({ root: disk.root, baseline, changes: changes({ added: ['A/y.md'] }), files: files('A/y.md') });
  assert.deepEqual([fresh.status, fresh.internal], ['refused', true]);
  assert.equal(disk.snapshot(), snapshot);

  const { disk: d2, baseline: b2 } = await opened(WITH_PIC, { noMove: true });
  const before = d2.snapshot();
  const stuck = await writeBack({ root: d2.root, baseline: b2, changes: changes({ added: ['A/y/assets/pic.png'], removed: [PIC] }), files: files('A/y/assets/pic.png') });
  assert.deepEqual([stuck.status, stuck.undone], ['failed', true], JSON.stringify(stuck));
  assert.match(stuck.message, /cannot move files/);
  assert.equal(d2.snapshot(), before);
});

test('a file whose text reads like a stub is no stub: only the selection makes one', async () => {
  const { disk, baseline, vault } = await opened({ 'A/fake.md': new TextDecoder().decode(stubOf('A/x/assets/pic.png')) });
  assert.equal(baseline.get('A/fake.md').stub, undefined);
  const snapshot = disk.snapshot();
  const moved = await writeBack({ root: disk.root, baseline, changes: changes({ added: ['A/moved.md'], removed: ['A/fake.md'] }), files: new Map([['A/moved.md', vault.files.get('A/fake.md')]]) });
  assert.equal(moved.status, 'refused');
  assert.equal(disk.snapshot(), snapshot);
});

test('a removed text with the bytes of a stub is not moved in its place', async () => {
  const text = new TextDecoder().decode(stubOf(PIC));
  const { disk, baseline, vault } = await opened({ [PIC]: 'PNG-bytes', 'A/fake.md': text });
  const to = 'A/y/assets/pic.png';
  const result = await writeBack({ root: disk.root, baseline, changes: changes({ added: [to], removed: ['A/fake.md', PIC] }), files: new Map([[to, vault.files.get(PIC)]]) });
  assert.equal(result.status, 'written', JSON.stringify(result));
  assert.deepEqual(disk.files(), { [to]: 'PNG-bytes' });
});

test('a moved stub is moved back when a later step fails, and a stub changed on disk is a conflict', async () => {
  const { disk, baseline, vault } = await opened(WITH_PIC);
  const snapshot = disk.snapshot();
  const to = 'A/y/assets/pic.png';
  const change = { root: disk.root, baseline, changes: changes({ added: [to], modified: ['A/ROADMAP/tasks/c.md'], removed: [PIC] }), files: new Map([[to, vault.files.get(PIC)], ['A/ROADMAP/tasks/c.md', enc('c2')]]) };
  disk.failOn = (op, path) => op === 'close' && path === 'A/ROADMAP/tasks/c.md';
  const failed = await writeBack(change);
  disk.failOn = null;
  assert.deepEqual([failed.status, failed.undone], ['failed', true], JSON.stringify(failed));
  assert.equal(disk.snapshot(), snapshot);
  disk.write(PIC, 'another PNG');
  assert.deepEqual((await writeBack(change)).conflicts, [{ path: PIC, reason: 'changed' }]);
});

test('a moved stub does not go back over a file made at its old place since', async () => {
  const { disk, baseline, vault } = await opened({ [PIC]: 'PNG-bytes', 'A/a.md': 'a' });
  const to = 'A/y/assets/pic.png';
  failAt(disk, 'create', 'A/a.md', () => disk.write(PIC, 'theirs'));
  const files = new Map([[to, vault.files.get(PIC)], ['A/a.md', enc('x')]]);
  const result = await writeBack({ root: disk.root, baseline, changes: changes({ added: [to], modified: ['A/a.md'], removed: [PIC] }), files });
  assert.deepEqual([result.status, result.undone, result.leftover], ['failed', false, [to]], JSON.stringify(result));
  assert.deepEqual(disk.files(), { [PIC]: 'theirs', [to]: 'PNG-bytes', 'A/a.md': 'a' });
});
