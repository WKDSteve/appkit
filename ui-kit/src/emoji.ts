// The emojis of the picker (`EmojiPicker.svelte`): their names and keywords in the language of the page, by group, from
// emojibase-data (MIT, Miles Johnson; the data of Unicode CLDR), packed into `src/emoji-data/`. Loaded with `import()`
// when the picker opens, never from the network at run time and never in the start of a page (about 150 to 160 kB a language).

/** One emoji as the picker offers it. */
export interface EmojiEntry {
  /** The emoji itself, as it is written into a field. */
  emoji: string;
  /** Its name in the language of the page ("rocket", "Rakete"). */
  label: string;
  /** Words it is found by besides its name. */
  tags: readonly string[];
  /** The number of its group (`EmojiGroup.group`). */
  group: number;
}

/** A group of emojis ("Smileys & Emotion") in the order of Unicode. */
export interface EmojiGroup {
  group: number;
  name: string;
}

export interface EmojiData {
  emojis: readonly EmojiEntry[];
  groups: readonly EmojiGroup[];
}

/** The languages the picker has names for. */
export type EmojiLang = 'en' | 'de';

/** The words of the picker. */
export interface EmojiPickerLabels {
  title: string;
  /** The label of the search box. */
  search: string;
  /** The label of the choice of a group. */
  group: string;
  /** The name of the list of emojis. */
  list: string;
  close: string;
  loading: string;
  failed: string;
  /** No emoji matches the search. */
  none: string;
  /** How many emojis are shown, `{n}`. */
  count: string;
  /** Only the first `{n}` hits are shown. */
  more: string;
}

/** The labels of `EmojiPicker` from a dictionary that holds the `kit.emoji.*` keys of `kitTexts`. */
export function emojiPickerLabels(t: (key: string) => string): EmojiPickerLabels {
  return {
    title: t('kit.emoji.title'),
    search: t('kit.emoji.search'),
    group: t('kit.emoji.group'),
    list: t('kit.emoji.list'),
    close: t('kit.emoji.close'),
    loading: t('kit.emoji.loading'),
    failed: t('kit.emoji.failed'),
    none: t('kit.emoji.none'),
    count: t('kit.emoji.count'),
    more: t('kit.emoji.more'),
  };
}

/** The group of the parts of an emoji (skin tones, hair): no emoji to choose by itself. */
const COMPONENT_GROUP = 2;

interface RawEmoji {
  unicode?: unknown;
  label?: unknown;
  tags?: unknown;
  group?: unknown;
  order?: unknown;
}

interface RawGroup {
  message?: unknown;
  order?: unknown;
}

/**
 * The emojis and groups of the data of emojibase (`compact.json` and `messages.json` of one language): only those of a
 * group (not the regional indicators), not the components, without the variants of a skin tone (`skins`), in the order of
 * Unicode. Anything that is not an emoji as described is left out.
 */
export function emojiData(compact: unknown, messages: unknown): EmojiData {
  const emojis: { entry: EmojiEntry; order: number }[] = [];
  for (const raw of Array.isArray(compact) ? (compact as RawEmoji[]) : []) {
    const { unicode, label, tags, group, order } = raw ?? {};
    if (typeof unicode !== 'string' || typeof label !== 'string' || typeof group !== 'number') continue;
    if (group === COMPONENT_GROUP) continue;
    const words = Array.isArray(tags) ? tags.filter((w): w is string => typeof w === 'string') : [];
    emojis.push({ entry: { emoji: unicode, label, tags: words, group }, order: typeof order === 'number' ? order : Infinity });
  }
  emojis.sort((a, b) => a.order - b.order);
  const used = new Set(emojis.map((e) => e.entry.group));
  const rawGroups = (messages as { groups?: unknown } | null)?.groups;
  const groups: EmojiGroup[] = [];
  for (const raw of Array.isArray(rawGroups) ? (rawGroups as RawGroup[]) : []) {
    const { message, order } = raw ?? {};
    if (typeof message === 'string' && typeof order === 'number' && used.has(order)) groups.push({ group: order, name: message });
  }
  groups.sort((a, b) => a.group - b.group);
  return { emojis: emojis.map((e) => e.entry), groups };
}

/**
 * The emojis of one language as the kit keeps them (`src/emoji-data/<lang>.json`, written by `tools/emoji-data.mjs`
 * from emojibase-data): the groups, and each emoji as `[emoji, label, tags, group]`. A third of the data of emojibase,
 * which also carries the skin tones, the order and the code points: a page that bundles everything (the web variant
 * of an app) takes it whole.
 */
export interface PackedEmojis {
  groups: EmojiGroup[];
  emojis: [string, string, string[], number][];
}

export function packEmojis(data: EmojiData): PackedEmojis {
  return { groups: [...data.groups], emojis: data.emojis.map((e) => [e.emoji, e.label, [...e.tags], e.group]) };
}

/** The emojis of a packed file; anything that is not as described is left out. */
export function unpackEmojis(packed: unknown): EmojiData {
  const { groups, emojis } = (packed ?? {}) as { groups?: unknown; emojis?: unknown };
  const entries: EmojiEntry[] = [];
  for (const raw of Array.isArray(emojis) ? (emojis as unknown[]) : []) {
    if (!Array.isArray(raw)) continue;
    const [emoji, label, tags, group] = raw as unknown[];
    if (typeof emoji !== 'string' || typeof label !== 'string' || typeof group !== 'number' || !Array.isArray(tags)) continue;
    const entry: EmojiEntry = { emoji, label, tags: tags.filter((w): w is string => typeof w === 'string'), group };
    wordsOf(entry);
    entries.push(entry);
  }
  const named: EmojiGroup[] = [];
  for (const raw of Array.isArray(groups) ? (groups as unknown[]) : []) {
    const { group, name } = (raw ?? {}) as { group?: unknown; name?: unknown };
    if (typeof group === 'number' && typeof name === 'string') named.push({ group, name });
  }
  return { emojis: entries, groups: named };
}

const loaded = new Map<EmojiLang, Promise<EmojiData>>();

/** The emojis in `lang`, loaded once per page. A failed load is tried again next time. */
export function loadEmojis(lang: EmojiLang): Promise<EmojiData> {
  let data = loaded.get(lang);
  if (!data) {
    data = (lang === 'de' ? import('./emoji-data/de.json') : import('./emoji-data/en.json')).then((file) =>
      unpackEmojis(file.default as unknown),
    );
    data.catch(() => loaded.delete(lang));
    loaded.set(lang, data);
  }
  return data;
}

/** A word as it is compared: lower case, without the marks over letters ("Gesicht", "gesicht"; "café", "cafe"). */
function folded(word: string): string {
  return word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** The folded words of the names and keywords of each emoji, made once (on load for the packed files). */
const searchWords = new WeakMap<EmojiEntry, string[]>();

function wordsOf(e: EmojiEntry): string[] {
  let words = searchWords.get(e);
  if (!words) {
    words = [e.label, ...e.tags].flatMap((w) => folded(w).split(/[\s:,-]+/u));
    searchWords.set(e, words);
  }
  return words;
}

/**
 * The emojis a search finds: every word of `query` begins a word of the name or a keyword ("smi fa" finds "smiling
 * face"); the emoji itself finds itself. An empty query finds nothing (the picker shows a group then).
 */
export function searchEmojis(emojis: readonly EmojiEntry[], query: string): EmojiEntry[] {
  const text = query.trim();
  if (text === '') return [];
  const asked = folded(text).split(/\s+/u);
  return emojis.filter((e) => {
    if (e.emoji === text) return true;
    const words = wordsOf(e);
    return asked.every((a) => words.some((w) => w.startsWith(a)));
  });
}
