// Writes the emojis of the picker (src/emoji-data/<lang>.json) from emojibase-data, the exact devDependency of ui-kit:
// only what the picker uses (emoji, name, keywords, group), a third of emojibase's files. Run it after raising
// emojibase-data: `node tools/emoji-data.mjs` (Node 23.6 or newer strips the types of emoji.ts). `--check` writes
// nothing and fails when a file is not what it would write (src/emoji.test.ts holds the same).
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { emojiData, packEmojis } from '../src/emoji.ts';

const require = createRequire(import.meta.url);
const LANGS = ['en', 'de'];

/**
 * JSON with the invisible characters of an emoji (the joiner U+200D, the tags of a flag) written as escapes: a source
 * file of the repository carries none of them (tools/check-control-chars.py), and JSON.parse gives the same string.
 */
function visibleJson(value) {
  return JSON.stringify(value).replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu, (c) =>
    [...Array(c.length).keys()].map((i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, '0')}`).join(''),
  );
}

/** The text of the packed file of `lang`: one emoji per line, so that a raise of emojibase reads as a diff. */
export function packedText(lang) {
  const compact = JSON.parse(readFileSync(require.resolve(`emojibase-data/${lang}/compact.json`), 'utf8'));
  const messages = JSON.parse(readFileSync(require.resolve(`emojibase-data/${lang}/messages.json`), 'utf8'));
  const packed = packEmojis(emojiData(compact, messages));
  const lines = packed.emojis.map((e) => visibleJson(e));
  return `{"groups":${JSON.stringify(packed.groups)},\n"emojis":[\n${lines.join(',\n')}\n]}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const lang of LANGS) {
    const file = fileURLToPath(new URL(`../src/emoji-data/${lang}.json`, import.meta.url));
    const text = packedText(lang);
    if (check) {
      let now = '';
      try {
        now = readFileSync(file, 'utf8');
      } catch {}
      if (now !== text) {
        console.error(`stale: ${file}`);
        stale++;
      }
    } else writeFileSync(file, text);
  }
  process.exit(stale === 0 ? 0 : 1);
}
