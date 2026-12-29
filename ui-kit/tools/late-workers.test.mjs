// The test files of late workers run once more (`node --test tools/late-workers.test.mjs`): the decision, and
// run-tests.mjs as a process in a small project whose workers are late, die or have a red test.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants, getPriority, setPriority } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { filesToRepeat, startTimedOut } from './late-workers.mjs';

// As vitest 5.0.3 words them.
const late = '[vitest-pool-runner]: Timeout waiting for worker to respond';
const slow = (file) => ({
  message: `[vitest-pool]: Failed to start forks worker for test files ${file}.`,
  cause: { message: late },
});
const slower = { message: '[vitest-pool]: Timeout starting forks runner.' };
const crashed = {
  message: '[vitest-pool]: Worker forks emitted error.',
  cause: { message: 'Worker exited unexpectedly with exit code 3 during starting state' },
};
const wanted = ['a', 'b', 'c'];

test('a worker that was not up in time is told from every other error', () => {
  assert.equal(startTimedOut(slow('a')), true);
  assert.equal(startTimedOut(slower), true);
  for (const error of [
    crashed,
    { ...crashed, cause: { message: late } },
    { ...slow('a'), cause: { message: 'spawn ENOENT' } },
    { ...slow('a'), cause: { message: `${late}, and more` } },
    { message: `Error: ${slower.message}` },
    { message: `${slower.message} And more.` },
    { message: 'boom' },
    {},
  ]) {
    assert.equal(startTimedOut(error), false, JSON.stringify(error));
  }
});

test('the files whose worker was not up in time run once more', () => {
  assert.deepEqual(filesToRepeat({ wanted, ran: ['b'], failed: false, errors: [slow('a'), slower] }), ['a', 'c']);
});

test('anything else keeps the run as it is', () => {
  const none = (run) => assert.deepEqual(filesToRepeat({ wanted, ran: ['b', 'c'], failed: false, errors: [], ...run }), []);
  none({ ran: wanted });
  none({ errors: [crashed] });
  none({ errors: [slow('a')], failed: true });
  none({ ran: ['c'], errors: [slow('a'), crashed] });
  // A file is missing that no error explains, or an error speaks of more files than are missing.
  none({ ran: ['c'], errors: [slow('a')] });
  none({ errors: [slow('a'), slow('b')] });
});

test('the kit itself is wired to it', () => {
  const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  assert.equal(JSON.parse(read('package.json')).scripts.test, 'node tools/run-tests.mjs');
  assert.match(read('vite.config.ts'), /plugins: \[[^\]]*\blateWorkers\(\)/);
});

const TOOLS = fileURLToPath(new URL('.', import.meta.url));
let project = '';

before(() => {
  // Below node_modules: the project finds vitest there, and git does not see it.
  project = mkdtempSync(join(TOOLS, '..', 'node_modules', '.late-workers-'));
  // The limit of 60 s is a constant in vitest. Here it is over as soon as the worker that is to be late says so, not
  // after a time: a machine that is slow for real must not make another one late. One worker at a time, so it is clear
  // whose limit that is. The second limit of vitest, 90 s for the same start, never ends here. END=load: vitest ends
  // while it reads its configuration; END=done: it is killed after its last test.
  writeFileSync(
    join(project, 'vitest.config.mjs'),
    `import { lateWorkers } from ${JSON.stringify(new URL('./late-workers.mjs', import.meta.url).href)};
import { existsSync, rmSync } from 'node:fs';
const timer = globalThis.setTimeout;
const mark = process.env.TURNS + 'late';
if (process.env.END === 'load') process.exit(1);
const end = {
  name: 'end',
  configureVitest({ vitest }) {
    const kill = () => process.kill(process.pid, 'SIGKILL');
    if (process.env.END === 'done') vitest.config.reporters.push({ onTestRunEnd: kill });
  },
};
globalThis.setTimeout = (call, ms, ...rest) => {
  if (ms === 90000) return timer(() => {}, 0);
  if (ms !== 60000) return timer(call, ms, ...rest);
  const poll = setInterval(() => {
    if (!existsSync(mark)) return;
    clearInterval(poll);
    rmSync(mark);
    call();
  }, 20);
  return poll;
};
export default {
  plugins: [lateWorkers(), end],
  test: { maxWorkers: 1, include: ['*.test.mjs'], exclude: [], execArgv: ['--import', ${JSON.stringify(new URL(`file:///${join(project, 'load.mjs').replaceAll('\\', '/')}`).href)}] },
};
`
  );
  // What the first workers do that start: MODE names it, one letter each (l: late, d: dies, s: a rejection nobody handles). mkdir takes a turn.
  writeFileSync(
    join(project, 'load.mjs'),
    `import { mkdirSync, writeFileSync } from 'node:fs';
import { getPriority } from 'node:os';
writeFileSync(process.env.TURNS + 'priority', String(getPriority()));
let turn = 0;
for (; ; turn++) try { mkdirSync(process.env.TURNS + turn); break; } catch (error) { if (error.code !== 'EEXIST') throw error; }
const does = process.env.MODE[turn];
if (does === 'd') process.exit(3);
globalThis.STRAY = does === 's';
if (does === 'l') {
  writeFileSync(process.env.TURNS + 'late', '');
  await new Promise((done) => setTimeout(done, 300000));
}
`
  );
  const file = (name, value) =>
    writeFileSync(
      join(project, name),
      `import { expect, test } from 'vitest'; if (globalThis.STRAY) Promise.reject(new Error('stray')); test('is', () => expect(${value}).toBe(['${name}', 'both'].includes(process.env.RED) ? 0 : 1));`
    );
  file('a.test.mjs', 1);
  file('b.test.mjs', 1);
});
after(() => rmSync(project, { recursive: true, force: true }));

let runs = 0;
/** Runs the project; `mode` as in load.mjs. */
function run(mode, { red = '', end = '', args = [] } = {}) {
  const turns = join(project, `run${runs++}`);
  mkdirSync(turns);
  const env = { ...process.env, MODE: mode, TURNS: join(turns, 't'), RED: red, END: end, NO_COLOR: '1' };
  // This test runs in `node --test`, whose variable would change what the inner node prints.
  delete env.NODE_TEST_CONTEXT;
  // And in the CI the red runs made here on purpose are not to stand in the summary of the job.
  delete env.GITHUB_ACTIONS;
  delete env.GITHUB_STEP_SUMMARY;
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(TOOLS, 'run-tests.mjs'), ...args], {
    cwd: project,
    env,
    encoding: 'utf8',
    timeout: 300_000,
  });
  return { status, again: stdout.includes('Once more, only these:'), out: stdout + stderr, turns };
}

test('a run without a late worker is one run', () => {
  const { status, again, out } = run('..');
  assert.deepEqual({ status, again }, { status: 0, again: false }, out);
});

test(
  'a run started below normal priority goes on at normal, its workers too',
  { skip: process.platform !== 'win32' && 'n/a: only Windows has priority classes a program may raise again by itself' },
  () => {
    const before = getPriority();
    const { PRIORITY_BELOW_NORMAL, PRIORITY_NORMAL } = constants.priority;
    let ran;
    try {
      setPriority(PRIORITY_BELOW_NORMAL);
      ran = run('..');
    } finally {
      setPriority(before);
    }
    assert.equal(ran.status, 0, ran.out);
    assert.equal(Number(readFileSync(join(ran.turns, 'tpriority'), 'utf8')), PRIORITY_NORMAL);
  }
);

test('a late worker: its file runs once more, and only that decides', () => {
  const { status, again, out } = run('l.');
  assert.deepEqual({ status, again }, { status: 0, again: true }, out);
  assert.equal(out.match(/Test Files +1 passed \(1\)/g)?.length, 2, out);
});

test('two late workers: both files run once more', () => {
  const { status, again, out } = run('ll');
  assert.deepEqual({ status, again }, { status: 0, again: true }, out);
  assert.match(out, /Test Files +2 passed \(2\)/);
});

test('a late worker beside an error of another file, a run that is cut off: red, no second run', () => {
  for (const [mode, options] of /** @type {const} */ ([
    ['ls', {}],
    ['l.', { end: 'load' }],
    ['l.', { end: 'done' }],
  ])) {
    const { status, again, out } = run(mode, options);
    assert.deepEqual({ ok: status === 0, again }, { ok: false, again: false }, out);
  }
});

test('late again: red', () => {
  const { status, again, out } = run('lll');
  assert.deepEqual({ status, again }, { status: 1, again: true }, out);
});

test('a red test in the second run: red', () => {
  const { status, again, out } = run('ll', { red: 'a.test.mjs' });
  assert.deepEqual({ status, again }, { status: 1, again: true }, out);
});

test('a worker that dies, a red test, a red test beside a late worker: red, no second run', () => {
  for (const [mode, options] of /** @type {const} */ ([
    ['d.', {}],
    ['..', { red: 'b.test.mjs' }],
    ['l.', { red: 'both' }],
  ])) {
    const { status, again, out } = run(mode, options);
    assert.deepEqual({ status, again }, { status: 1, again: false }, out);
  }
});

test('with arguments it is vitest run with them: no second run, a wrong option is an error', () => {
  const late1 = run('l', { args: ['a.test.mjs'] });
  assert.deepEqual({ status: late1.status, again: late1.again }, { status: 1, again: false }, late1.out);
  assert.equal(run('..', { args: ['a.test.mjs'] }).status, 0);
  assert.equal(run('..', { args: ['--testNamPattern=is'] }).status, 1);
});
