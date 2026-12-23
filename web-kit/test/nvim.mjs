// A Neovim a test (or a tool of the kit) starts to ask it what it answers: without the person's configuration and
// without their environment, which could change an answer. Not a test itself.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PARITY = join(dirname(fileURLToPath(import.meta.url)), 'shim-parity.lua');

const PASS = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'LC_CTYPE'];

function environment(home) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) if (PASS.includes(name.toUpperCase())) env[name] = value;
  for (const name of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${name}_HOME`] = join(home, name.toLowerCase());
  return env;
}

/** The first line of `nvim --version` ("NVIM v0.12.2"), or null when there is no nvim. */
export function nvimVersion() {
  try {
    return execFileSync('nvim', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/)[0];
  } catch {
    return null;
  }
}

/** What the Lua text `code` writes to stdout in nvim; `args` are its `arg`. */
export function nvimLua(code, args = []) {
  const home = mkdtempSync(join(tmpdir(), 'appkit-web-nvim-'));
  try {
    const script = join(home, 'run.lua');
    writeFileSync(script, code);
    return execFileSync('nvim', ['-n', '-i', 'NONE', '--headless', '-u', 'NONE', '-l', script, ...args], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: environment(home),
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** The lines `<name>\t<value>` of shim-parity.lua as nvim answers them. */
export function nvimParity() {
  return nvimLua('io.stdout:write(dofile(arg[1]), "\\n")', [PARITY]);
}
