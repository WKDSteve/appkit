// The data of the emoji picker: what is taken from emojibase, in which order, and what a search finds.
import { describe, expect, it } from 'vitest';
import { emojiData, emojiPickerLabels, loadEmojis, searchEmojis, type EmojiEntry } from './emoji';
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
