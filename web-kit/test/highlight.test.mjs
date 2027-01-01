// The colours of a text and the language of a file, as plain JavaScript: made from ui-kit, which keeps the source and
// the tests of every language. Here: nothing drifted, and a page without a build can use it.
//
//   node --test test/highlight.test.mjs        (from web-kit/, after the install of ui-kit)

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { canHighlight, highlight } from '../src/highlight.js';
import * as language from '../src/language.js';
import { classic } from '../src/worker-source.js';
import { made } from '../tools/from-ui-kit.mjs';

const text = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const classes = (runs) => runs.filter((run) => run.cls).map((run) => [run.cls, run.text]);

test('what is committed is what ui-kit makes (else: node tools/from-ui-kit.mjs)', () => {
  const now = made();
  assert.deepEqual(Object.keys(now).sort(), ['highlight.d.ts', 'highlight.js', 'language.d.ts', 'language.js']);
  for (const [file, want] of Object.entries(now)) assert.ok(text(file) === want, `${file} is not the one of ui-kit`);
});

test('JSON and CSV come as runs of text and class', () => {
  const [line] = highlight('{"a": [1, true]}', 'json');
  assert.deepEqual(classes(line).filter(([cls]) => cls !== 'punct'), [['key', '"a"'], ['number', '1'], ['literal', 'true']]);
  const csv = highlight('name;n\n"a;b";2', 'csv');
  assert.equal(csv.length, 2);
  assert.ok(classes(csv[1]).some(([cls, t]) => cls === 'string' && t.includes('a;b')));
});

test('the runs of a line are the line, and markup in a text stays text', () => {
  for (const [lang, source] of [
    ['json', '{"x": "<script>alert(1)</script>"}'],
    ['csv', '<script>alert(1)</script>,1'],
    ['xml', '<a><script>alert(1)</script></a>'],
    ['log', '2027-01-01 ERROR <script>alert(1)</script>'],
  ]) {
    const runs = highlight(source, lang).flat();
    assert.equal(runs.map((run) => run.text).join(''), source, lang);
    for (const run of runs) assert.deepEqual(Object.keys(run).filter((key) => key !== 'text' && key !== 'cls'), []);
  }
});

test('XML is named, but has no colours yet: one run without a class', () => {
  assert.equal(language.languageForPath('a/b.xml'), 'xml');
  assert.equal(canHighlight('xml'), false);
  assert.deepEqual(highlight('<a/>', 'xml'), [[{ text: '<a/>' }]]);
});

test('the language of a file by its name', () => {
  assert.equal(language.languageForPath('C:\\x\\Data.JSON'), 'json');
  assert.equal(language.languageForPath('x/Makefile'), 'makefile');
  assert.equal(language.languageForPath('constructor'), 'plaintext');
});

test('no reader of tables comes along, and both can be a part of a classic script', () => {
  for (const file of ['highlight.js', 'language.js']) {
    assert.ok(!/parseDelimited/.test(text(file)), file);
    assert.doesNotThrow(() => new Function(classic(text(file))), file);
  }
});
