// The data of the emoji picker: what is taken from emojibase, in which order, and what a search finds.
import { describe, expect, it, vi } from 'vitest';
import { emojiData, emojiPickerLabels, loadEmojis, packEmojis, searchEmojis, unpackEmojis, type EmojiEntry } from './emoji';
import { packedText } from '../tools/emoji-data.mjs';
import deFile from './emoji-data/de.json?raw';
import noticesFile from '../THIRD_PARTY_NOTICES.md?raw';
import packageFile from '../package.json?raw';
import enFile from './emoji-data/en.json?raw';
import { kitTexts, lookup } from './i18n';

const entry = (emoji: string, label: string, tags: string[] = [], group = 0): EmojiEntry => ({ emoji, label, tags, group });

describe('emojiData', () => {
  it('keeps the emojis of a group in their order, leaves out the components and what is no emoji', () => {
    const compact = [
      { unicode: '😃', label: 'grinning face with big eyes', tags: ['face', 'smile'], group: 0, order: 2 },
      { unicode: '😀', label: 'grinning face', tags: ['face'], group: 0, order: 1 },
      { unicode: '🏻', label: 'light skin tone', group: 2, order: 3 },
      { unicode: '🇦', label: 'regional indicator A', order: 4 },
      { unicode: '🚀', label: 'rocket', tags: ['space', 7], group: 5, order: 5 },
      { label: 'no emoji', group: 0, order: 6 },
      null,
    ];
    const messages = {
      groups: [
        { key: 'smileys-emotion', message: 'smileys & emotion', order: 0 },
        { key: 'component', message: 'component', order: 2 },
        { key: 'travel-places', message: 'travel & places', order: 5 },
        { key: 'flags', message: 'flags', order: 9 },
      ],
    };
    const data = emojiData(compact, messages);
    expect(data.emojis.map((e) => e.emoji)).toEqual(['😀', '😃', '🚀']);
    expect(data.emojis[2]?.tags).toEqual(['space']);
    expect(data.groups).toEqual([
      { group: 0, name: 'smileys & emotion' },
      { group: 5, name: 'travel & places' },
    ]);
  });

  it('gives nothing for data that are not a list', () => {
    expect(emojiData({}, null)).toEqual({ emojis: [], groups: [] });
  });
});

describe('the packed data', () => {
  it('are what tools/emoji-data.mjs makes of emojibase-data (run it after raising emojibase-data)', () => {
    for (const [lang, file] of [['en', enFile], ['de', deFile]] as const) {
      expect(file === packedText(lang), `src/emoji-data/${lang}.json is stale`).toBe(true);
    }
  });

  it('unpack to what was packed, and leave out what is not an emoji', () => {
    const data = { emojis: [entry('🚀', 'rocket', ['space'], 5)], groups: [{ group: 5, name: 'travel' }] };
    expect(unpackEmojis(JSON.parse(JSON.stringify(packEmojis(data))))).toEqual(data);
    expect(unpackEmojis({ emojis: [['🚀', 'rocket', 'space', 5], 'x', ['😀', 'grin', [1, 'face'], 0]], groups: [{ group: '1' }] })).toEqual({
      emojis: [entry('😀', 'grin', ['face'], 0)],
      groups: [],
    });
    expect(unpackEmojis(null)).toEqual({ emojis: [], groups: [] });
  });

  it('keep the joiner of an emoji (written as an escape in the file)', async () => {
    const en = await loadEmojis('en');
    expect(en.emojis.find((e) => e.label === 'face in clouds')?.emoji).toBe('\u{1F636}\u200D\u{1F32B}\uFE0F');
    expect(en.emojis.find((e) => e.label === 'flag: England')?.emoji.length).toBe(14);
  });
});

describe('searchEmojis', () => {
  const list = [
    entry('😀', 'grinning face', ['face', 'grin']),
    entry('😊', 'smiling face with smiling eyes', ['blush', 'eye']),
    entry('☕', 'Heißgetränk', ['Café', 'Kaffee']),
    entry('🚀', 'rocket', ['space']),
  ];

  it('finds by the beginnings of the words of the name and the keywords, every word asked', () => {
    expect(searchEmojis(list, 'smi fa').map((e) => e.emoji)).toEqual(['😊']);
    expect(searchEmojis(list, 'face').map((e) => e.emoji)).toEqual(['😀', '😊']);
    expect(searchEmojis(list, 'spa').map((e) => e.emoji)).toEqual(['🚀']);
    // inside a word is no hit
    expect(searchEmojis(list, 'ocket')).toEqual([]);
  });

  it('compares without case and marks, and the emoji finds itself', () => {
    expect(searchEmojis(list, 'CAFE').map((e) => e.emoji)).toEqual(['☕']);
    expect(searchEmojis(list, 'heiss')).toEqual([]);
    expect(searchEmojis(list, 'heiß').map((e) => e.emoji)).toEqual(['☕']);
    expect(searchEmojis(list, ' 🚀 ').map((e) => e.emoji)).toEqual(['🚀']);
  });

  it('folds the words of the loaded emojis once, not again on each search', async () => {
    const en = await loadEmojis('en');
    const normalize = vi.spyOn(String.prototype, 'normalize');
    try {
      expect(searchEmojis(en.emojis, 'rocket').map((e) => e.emoji)).toContain('🚀');
      // only the query is folded
      expect(normalize.mock.calls.length).toBeLessThan(5);
    } finally {
      normalize.mockRestore();
    }
  });

  it('finds nothing for an empty search', () => {
    expect(searchEmojis(list, '   ')).toEqual([]);
  });
});

describe('loadEmojis', () => {
  it('loads the names in English and German, the same emojis in both, once per language', async () => {
    const en = await loadEmojis('en');
    const de = await loadEmojis('de');
    expect(await loadEmojis('en')).toBe(en);
    expect(en.emojis.length).toBeGreaterThan(1500);
    expect(de.emojis.map((e) => e.emoji)).toEqual(en.emojis.map((e) => e.emoji));
    expect(en.groups.some((g) => g.group === 2)).toBe(false);
    expect(searchEmojis(en.emojis, 'rocket').map((e) => e.emoji)).toContain('🚀');
    expect(searchEmojis(de.emojis, 'rakete').map((e) => e.emoji)).toContain('🚀');
    expect(de.groups[0]?.name).not.toBe(en.groups[0]?.name);
  });
});

describe('emojiPickerLabels', () => {
  it('has a text for every label in both languages', () => {
    for (const lang of ['en', 'de'] as const) {
      const labels = emojiPickerLabels((key) => lookup(kitTexts[lang], key));
      for (const [name, text] of Object.entries(labels)) expect(text, `${lang} ${name}`).not.toMatch(/^kit\./);
    }
  });
});

describe('the notices of the emoji data', () => {
  it('name the version of emojibase-data the files are packed from, with both licenses', () => {
    const pkg = JSON.parse(packageFile) as { devDependencies: Record<string, string>; files: string[] };
    const notices = noticesFile;
    expect(notices).toContain(`emojibase-data](https://emojibase.dev) ${pkg.devDependencies['emojibase-data']},`);
    expect(notices).toContain('Copyright (c) 2017-2019 Miles Johnson');
    expect(notices).toContain('UNICODE LICENSE V3');
    expect(pkg.files).toContain('THIRD_PARTY_NOTICES.md');
  });
});
