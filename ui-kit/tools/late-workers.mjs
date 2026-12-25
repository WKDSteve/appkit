// Which test files of a vitest run never ran because their worker was not up in time (run-tests.mjs runs them again).

import { writeFileSync } from 'node:fs';

/** The variable that names the file the plugin writes to; without it the plugin does nothing. */
export const LOG = 'UI_KIT_LATE_WORKERS';

/** @typedef {{ message?: string, cause?: { message?: string } }} RunError */

/**
 * Whether the error says that a worker was not up in time, and nothing else (a worker that died says so differently).
 *
 * @param {RunError} error
 */
export function startTimedOut(error) {
  const message = error.message ?? '';
  if (/^\[vitest-pool\]: Timeout starting \S+ runner\.$/.test(message)) return true;
  return (
    message.startsWith('[vitest-pool]: Failed to start ') &&
    error.cause?.message === '[vitest-pool-runner]: Timeout waiting for worker to respond'
  );
}

/**
 * The files to run once more, or none if the run is to stay as it is.
 *
 * @param {{ wanted: string[], ran: string[], failed: boolean, errors: RunError[] }} run `wanted`: the files of the run,
 *   `ran`: those that came to a result, `failed`: whether a test or a file failed
 * @returns {string[]}
 */
export function filesToRepeat({ wanted, ran, failed, errors }) {
  if (failed || !errors.every(startTimedOut)) return [];
  const missing = wanted.filter((file) => !ran.includes(file));
  // One error per file that is missing: else something is missing that no error explains.
  return missing.length === errors.length ? missing : [];
}

/**
 * The plugin for the vitest configuration: writes the files to repeat, as JSON, to the file that `LOG` names. Only as the
 * process ends by itself: a run that was killed, even after its last test, leaves nothing to go by.
 */
export function lateWorkers() {
  /** @type {string[]} */
  let wanted = [];
  const reporter = {
    /** @param {ReadonlyArray<{ moduleId: string }>} files */
    onTestRunStart(files) {
      wanted = files.map((file) => file.moduleId);
    },
    /**
     * @param {ReadonlyArray<{ moduleId: string, ok: () => boolean }>} modules
     * @param {ReadonlyArray<RunError>} errors
     */
    onTestRunEnd(modules, errors) {
      const files = filesToRepeat({
        wanted,
        ran: modules.map((file) => file.moduleId),
        failed: modules.some((file) => !file.ok()),
        errors: [...errors],
      });
      process.once('exit', () => writeFileSync(/** @type {string} */ (process.env[LOG]), JSON.stringify(files)));
    },
  };
  return {
    name: 'late-workers',
    /** @param {{ vitest: { config: { reporters: unknown[] } } }} context */
    configureVitest({ vitest }) {
      if (process.env[LOG]) vitest.config.reporters.push(reporter);
    },
  };
}
