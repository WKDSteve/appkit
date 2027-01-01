// `pnpm test:browser`: every `browser/*.browser.cjs`, each a program of its own with its own page, server and browser.
// Two at a time, which a machine with little memory stands too. The output of each comes in one piece when it ends. A
// script that hangs is ended after five minutes and counts as red. With arguments only the scripts of these names run
// (`pnpm test:browser parts menubar`).

import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../browser/', import.meta.url));
const AT_ONCE = 2;
const LIMIT = 5 * 60_000;

const wanted = process.argv.slice(2);
const all = readdirSync(DIR)
  .filter((file) => file.endsWith('.browser.cjs'))
  .map((file) => file.slice(0, -'.browser.cjs'.length));
const unknown = wanted.filter((name) => !all.includes(name));
const names = wanted.length > 0 ? wanted : all;
if (unknown.length > 0 || names.length === 0) {
  console.error(`no such script: ${unknown.join(', ') || DIR}; there are ${all.join(', ')}`);
  process.exit(2);
}

/**
 * @param {string} name
 * @returns {Promise<boolean>} whether it was green
 */
function run(name) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [join(DIR, `${name}.browser.cjs`)], { timeout: LIMIT });
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => (said += part));
    child.on('error', (error) => (said += error.message));
    child.on('close', (code, signal) => {
      const how = code === 0 ? 'ok' : `RED (${signal ?? `exit ${code}`})`;
      console.log(`== ${name}: ${how}, ${Math.round((Date.now() - started) / 1000)} s\n${said.trimEnd()}\n`);
      resolve(code === 0);
    });
  });
}

const red = [];
const waiting = [...names];
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let name = waiting.shift(); name; name = waiting.shift()) if (!(await run(name))) red.push(name);
  }),
);
console.log(red.length > 0 ? `red: ${red.join(', ')}` : `${names.length} browser scripts green`);
process.exitCode = red.length > 0 ? 1 : 0;
