// The CSS of the kit against its browser target: Biome's useBaseline (`biome.jsonc`) checks every feature; these
// tests hold what the rule cannot see itself. Its target is the repository's (`.mwgrc`), the exceptions it is given
// have their fallback next to them, and the rule does find a feature outside the target in a file and in a
// component's <style> (a lint that checks nothing would pass as well). Plain Node, outside src/: it starts Biome.
//
//   pnpm lint:css        (from ui-kit/: biome lint, then this file)

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const kit = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = readFileSync(join(kit, 'biome.jsonc'), 'utf8');

/** The CSS files and components of the kit that biome.jsonc names. */
function styled() {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(path);
      } else if (/\.(css|svelte)$/.test(entry.name)) out.push({ file: path, text: readFileSync(path, 'utf8') });
    }
  };
  walk(join(kit, 'src'));
  walk(join(kit, 'browser'));
  return out;
}

test('biome.jsonc checks against the target of .mwgrc', () => {
  const target = JSON.parse(readFileSync(join(kit, '..', '.mwgrc'), 'utf8')).baseline;
  assert.equal(target, 'widely');
  assert.deepEqual(
    [...config.matchAll(/"available":\s*"([^"]+)"/g)].map((m) => m[1]),
    [target],
  );
});

test('user-select is allowed only where -webkit-user-select stands right before it, with the same value', () => {
  assert.match(config, /"allowProperties":\s*\["user-select"\]/);
  const missing = [];
  let seen = 0;
  for (const { file, text } of styled()) {
    const lines = text.split(/\r?\n/);
    lines.forEach((line, i) => {
      const m = line.match(/^\s*user-select:\s*([^;]+);/);
      if (!m) return;
      seen++;
      if (lines[i - 1]?.trim() !== `-webkit-user-select: ${m[1]};`) missing.push(`${file}:${i + 1}`);
    });
  }
  assert.ok(seen > 0, 'no user-select found: the walk reads nothing');
  assert.deepEqual(missing, []);
});

test('the anchored menu popup stands under the same test as canAnchorPopover', () => {
  const menu = readFileSync(join(kit, 'src', 'menu.ts'), 'utf8');
  const bar = readFileSync(join(kit, 'src', 'MenuBar.svelte'), 'utf8');
  assert.ok(menu.includes("env.supports('position-area: block-end') && env.supports('anchor-name: --a')"), 'menu.ts');
  assert.match(bar, /@supports \(position-area: block-end\) and \(anchor-name: --a\) \{\s*\.mb-menu \.mb-popup\[popover\]/);
  assert.equal(bar.split('position-area:').length - 1, 2, 'the test and the one declaration inside it');
});

test('useBaseline finds what is outside the target, in a CSS file and in a <style>, not inside @supports or an exception', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'appkit-ui-baseline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'biome.jsonc'), config);
  writeFileSync(
    join(dir, 'src', 'probe.css'),
    'a { backdrop-filter: blur(4px); }\n@supports (resize: both) { a { resize: both; } }\nb { -webkit-user-select: none; user-select: none; font-family: ui-monospace, monospace; }\n',
  );
  writeFileSync(join(dir, 'src', 'Probe.svelte'), '<p>x</p>\n<style>\n  a { width: abs(20% - 100px); }\n</style>\n');
  const biome = createRequire(join(kit, 'package.json')).resolve('@biomejs/biome/bin/biome');
  const run = spawnSync(process.execPath, [biome, 'lint', `--config-path=${join(dir, 'biome.jsonc')}`, '--reporter=json', dir], {
    encoding: 'utf8',
  });
  assert.equal(run.status, 1, `errors found make the step red: ${run.stderr}`);
  const found = JSON.parse(run.stdout)
    .diagnostics.map((d) => `${d.location.path.replace(/^.*[\\/]/, '')} ${d.category} ${d.message}`)
    .sort();
  assert.deepEqual(found, [
    "Probe.svelte lint/suspicious/useBaseline CSS function abs isn't part of the chosen Baseline.",
    "probe.css lint/suspicious/useBaseline CSS property backdrop-filter isn't part of the chosen Baseline.",
  ]);
});
