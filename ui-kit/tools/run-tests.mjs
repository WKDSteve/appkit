// `pnpm test`: `vitest run`, and once more the test files whose worker never started.
//
// On a machine that is full of other work a worker can take longer to start than the 60 to 90 seconds vitest gives it.
// None of the tests of that file ran then, and the run is red although nothing failed. Only that case is made up for,
// once: a test that failed, a worker that crashed and any other error keep the run red, and so does a file whose worker
// is late the second time too. With arguments it is `vitest run` with them and nothing else: somebody is looking.
//
// Not seen here: an error while vitest shuts down, in the same run as a late worker. It is printed ("error during
// close"), but the exit code is the one of the late worker too. An error that comes back is seen by the second run.
//
// The run goes at normal CPU priority, also when it was started lower (the local check starts its steps BelowNormal):
// the workers inherit the class, and under Windows such a process gets no CPU while others of normal priority fill every
// core. Tests ran into their 5 s then and no worker ended in time, however long the limits. Elsewhere it is left alone:
// raising a nice value back needs a privilege.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { constants, getPriority, setPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LOG } from './late-workers.mjs';

const VITEST = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));

/**
 * @param {string[]} args
 * @param {string} [log]
 * @returns {number} the exit code, 1 for a run that a signal ended
 */
function vitest(args, log) {
  const env = { ...process.env };
  delete env[LOG];
  if (log) env[LOG] = log;
  const { status, error } = spawnSync(process.execPath, [VITEST, 'run', ...args], { stdio: 'inherit', env });
  if (error) console.error(error.message);
  return status ?? 1;
}

/** @returns {number} */
function all() {
  const folder = mkdtempSync(join(tmpdir(), 'ui-kit-tests-'));
  try {
    const log = join(folder, 'late.json');
    const code = vitest([], log);
    if (code !== 1) return code;
    /** @type {string[]} */
    let files;
    try {
      files = JSON.parse(readFileSync(log, 'utf8'));
    } catch {
      return code; // the run did not come to its end, or something killed it
    }
    if (files.length === 0) return code;
    console.log(`\nThe worker of ${files.length} test file(s) was not up in time. Once more, only these:`);
    for (const file of files) console.log(`  ${file}`);
    return vitest(files);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const { PRIORITY_NORMAL } = constants.priority;
if (process.platform === 'win32' && getPriority() > PRIORITY_NORMAL) setPriority(PRIORITY_NORMAL);
const args = process.argv.slice(2);
process.exitCode = args.length > 0 ? vitest(args) : all();
