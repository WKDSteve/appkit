// The answers of shim-parity.lua as a map, and the file that keeps Neovim's (shim-parity.golden.txt,
// `<name> => <value>`: a tab in a tracked text file is refused here). Not a test itself.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const GOLDEN = new URL('./shim-parity.golden.txt', import.meta.url);

/** An answer of more characters than this is kept as its digest: a table of every code point is no text to read. */
const LONG = 1500;

/** The lines `<name>\t<value>` as a map. */
export function parseCases(text) {
  const cases = new Map();
  for (const line of String(text).trim().split(/\r?\n/)) {
    if (line.startsWith('#')) continue;
    const tab = line.indexOf('\t');
    const value = line.slice(tab + 1);
    cases.set(line.slice(0, tab), value.length > LONG ? `sha256:${createHash('sha256').update(value).digest('hex')}` : value);
  }
  return cases;
}

/** The golden file: the nvim that answered, and its answers. */
export function readGolden() {
  const text = readFileSync(GOLDEN, 'utf8');
  return { version: text.match(/^# (NVIM [^\s:]+)/)?.[1] ?? null, cases: parseCases(text.replace(/^(\S+) => /gm, '$1\t')) };
}

export function goldenText(version, cases) {
  return [`# ${version}: its answers to shim-parity.lua, written by \`node tools/shim-golden.mjs\``, ...Array.from(cases, ([name, value]) => `${name} => ${value}`), ''].join('\n');
}
