import { describe, expect, it } from 'vitest';
import { ago, coreTexts, lookup } from './i18n';
import examples from './pool.examples.json';
import golden from './pool.golden.json';
import WORDS from './pool.words.json';
import {
  isOccupied,
  poolColor,
  poolFrom,
  poolLandingLine,
  poolLands,
  poolMark,
  poolNote,
  poolRows,
  poolStateWord,
  poolTexts,
  poolUnreachable,
  type PoolAnswer,
  type PoolLanding,
  type PoolMachine,
  type PoolText,
} from './pool';

const words = { ...coreTexts.en, ...poolTexts.en };
const t: PoolText = (key, params) => lookup(words, key, params);
const NOW = Date.parse('2026-12-25T16:00:00Z');
const doc = (machines: unknown[], rest: object = {}) => ({ schema: 1, kind: 'hub.pool', status: 'ok', machines, ...rest });
const first = (machine: object): PoolMachine => poolFrom(doc([{ id: 'a', state: 'online', ...machine }]))?.machines[0] as PoolMachine;
const rows = (machine: PoolMachine) => Object.fromEntries(poolRows(machine, t, 'en', NOW).map((r) => [r.key, r.value]));

describe('poolFrom', () => {
  it('reads the example document of the hub', () => {
    const answer = poolFrom(golden);
    expect(answer).toMatchObject({ status: 'ok', stale: false, fetched: NOW, again: 60 });
    expect(answer?.machines.map((m) => [m.id, m.state, m.free])).toEqual([
      ['local', 'online', 0],
      ['attic', 'online', 2],
      ['linux', 'online', undefined],
      ['shelf', 'asleep', undefined],
      ['cellar', 'offline', undefined],
    ]);
  });

  it('is null for what is no answer of the route', () => {
    for (const bad of [null, 'x', [], {}, { ...doc([]), schema: 2 }, { ...doc([]), kind: 'hub.presence' }]) {
      expect(poolFrom(bad)).toBeNull();
    }
  });

  it('takes a machine once, only with an id, and what it does not know as unknown', () => {
    const answer = poolFrom(doc([{ id: 'a', state: 'dreaming' }, { id: 'a' }, { label: 'x' }, null, 3], { status: 'new word' }));
    expect(answer?.status).toBe('failed');
    expect(answer?.machines).toEqual([{ id: 'a', label: 'a', state: 'unknown', capabilities: [], last: [] }]);
  });

  it('keeps the time to the next ask within bounds', () => {
    const again = (value: unknown) => poolFrom(doc([], { again: value }))?.again;
    expect([again(0), again(600), again(1e9), again(undefined), again('5')]).toEqual([5, 600, 3600, 60, 60]);
  });
});

describe('what a machine shows', () => {
  it('never turns a number that is not said into 0', () => {
    for (const bad of [undefined, null, -1, 1.5, '1']) {
      const machine = first({ slots: 2, free: bad });
      expect(machine.free).toBeUndefined();
      expect(rows(machine)['places']).toBe('not known');
      expect(isOccupied(machine)).toBe(false);
    }
  });

  it('says how many places are free, and who has none is busy', () => {
    expect(rows(first({ slots: 2, free: 1 }))['places']).toBe('1 of 2 free');
    expect(rows(first({ free: 1 }))['places']).toBe('1 free');
    const full = first({ slots: 1, free: 0 });
    expect([poolStateWord(full, t), poolMark(full)]).toEqual(['busy', '◼']);
    // The number counts, not the run: one of two places is taken.
    expect(isOccupied(first({ slots: 2, free: 1, current: { what: 'ci commit' } }))).toBe(false);
  });

  it('without a number a run makes it busy, an open chat does not', () => {
    expect(isOccupied(first({ current: { what: 'busy' } }))).toBe(true);
    const chat = first({ current: { what: 'chat' } });
    expect(isOccupied(chat)).toBe(false);
    expect(rows(chat)['running']).toBe('an open chat (takes no place)');
  });

  it('says nothing about the places of a machine that sleeps', () => {
    const machine = first({ state: 'asleep', slots: 1 });
    expect(rows(machine)).toEqual({});
    expect(poolStateWord(machine, t)).toBe('asleep');
  });

  it('puts the lines of the example into words', () => {
    const machines = poolFrom(golden)?.machines ?? [];
    expect(rows(machines[0] as PoolMachine)).toEqual({
      places: '0 of 1 free',
      waiting: '2',
      running: 'ci commit, example.nvim, 0123abc, for 10 min',
      load: 'CPU 72 %, 6 GB of memory free',
      last: 'CLEAN, example.nvim, 4567cde, 60 min ago',
      week: '31 runs, 28 green',
      can: 'windows, rust',
    });
    expect(rows(machines[1] as PoolMachine)['load']).toBe('CPU 3 %, 12.2 GB of memory free');
  });

  it('leaves out a time that is none', () => {
    expect(rows(first({ current: { what: 'x', since: 'soon' } }))['running']).toBe('x');
  });
});

describe('what waits to land', () => {
  it('is missing for an engine without the list, and nothing is shown of an empty one', () => {
    const none = poolFrom(doc([])) as PoolAnswer;
    expect('landings' in none).toBe(false);
    expect(poolLands(none)).toBe(false);
    const lands = (landings: object) => poolLands(poolFrom(doc([], { landings })) as PoolAnswer);
    expect(lands({ entries: [], more: 0, unread: false })).toBe(false);
    expect(lands({ entries: [{ state: 'red' }] })).toBe(true);
    expect(lands({ entries: [], more: 2 })).toBe(true);
    expect(lands({ entries: 'no list', unread: true })).toBe(true);
  });

  it('takes a risk it does not know as none, and stays while the app does not answer', () => {
    const read = poolFrom(doc([], { landings: { entries: [{ state: 'red', risk: 'odd' }, { repo: 'x' }] } }));
    expect(read?.landings).toEqual({ entries: [{ state: 'red' }], more: 0, unread: false });
    expect(poolUnreachable(read).landings).toEqual(read?.landings);
  });
});

describe('poolNote', () => {
  it('is quiet when all is well, else says why, and that the list is old', () => {
    const good = poolFrom(golden);
    if (good === null) throw new Error('the example is no answer');
    expect(poolNote(good, t)).toBe('');
    expect(poolNote({ ...good, status: 'timeout', stale: true }, t)).toBe(
      'The machines took too long to answer. The list below is the last one that was read.',
    );
    expect(poolNote(poolUnreachable(null), t)).toBe('The app does not answer.');
    expect(poolUnreachable(good)).toMatchObject({ stale: true, fetched: good.fetched, machines: good.machines });
  });

  it('names what could not be read of the list, and keeps it while the app does not answer', () => {
    const answer = poolFrom(doc([{ id: 'a' }], { unread: { list: false, entries: 2 } }));
    if (answer === null) throw new Error('the example is no answer');
    expect(answer.unread).toEqual({ list: false, entries: 2 });
    expect(poolNote(answer, t)).toBe('Entries of your list of machines that could not be read: 2.');
    expect(poolNote(poolUnreachable(answer), t)).toBe(
      'The app does not answer. The list below is the last one that was read. Entries of your list of machines that could not be read: 2.',
    );
    for (const none of [undefined, null, 7, { list: 'yes', entries: -1 }, { list: false, entries: 0 }]) {
      expect(poolFrom(doc([], { unread: none }))).not.toHaveProperty('unread');
    }
  });
});

describe('the files for an app that cannot use this one', () => {
  const at = Date.parse(examples.now);
  const inWords =
    (lang: 'en' | 'de'): PoolText =>
    (key, params) =>
      lookup({ ...coreTexts[lang], ...poolTexts[lang] }, key, params);

  it.each(examples.machines)('machine: $name', ({ machine, state, rows: expected }) => {
    const read = poolFrom(doc([machine]))?.machines[0] as PoolMachine;
    const look = WORDS.states[state as keyof typeof WORDS.states];
    expect([poolMark(read), poolColor(read)]).toEqual([look.mark, look.color]);
    for (const lang of ['en', 'de'] as const) {
      const say = inWords(lang);
      expect(poolStateWord(read, say)).toBe(poolTexts[lang][`kit.pool.state.${state}` as keyof typeof poolTexts.en]);
      expect(poolRows(read, say, lang, at).map((r) => [r.label, r.value])).toEqual(expected[lang]);
    }
  });

  it.each(examples.answers)('answer: $name', (example) => {
    const { status, stale, note } = example;
    const read = poolFrom(doc([], { status, stale, unread: 'unread' in example ? example.unread : undefined }));
    const answer = status === 'unreachable' && read !== null ? { ...read, status: 'unreachable' as const } : read;
    if (answer === null) throw new Error('no answer');
    for (const lang of ['en', 'de'] as const) expect(poolNote(answer, inWords(lang))).toBe(note[lang]);
  });

  it('has an example of every state and every line', () => {
    expect(new Set(examples.machines.map((e) => e.state))).toEqual(new Set(Object.keys(WORDS.states)));
    expect(examples.machines.at(-1)?.rows.en.map((r) => r[0])).toEqual(
      WORDS.rows.map((key) => poolTexts.en[`kit.pool.${key}` as keyof typeof poolTexts.en]),
    );
  });

  it.each(examples.ago)('time: $seconds s', (example) => {
    for (const lang of ['en', 'de'] as const) expect(ago(inWords(lang), example.seconds * 1000)).toBe(example[lang]);
  });

  it.each(examples.landings)('landing: $name', ({ landing, mark, color, en, de }) => {
    const read = poolFrom(doc([], { landings: { entries: [landing] } }))?.landings?.entries[0] as PoolLanding;
    expect(poolLandingLine(read, inWords('en'), at)).toEqual({ mark, color, text: en });
    expect(poolLandingLine(read, inWords('de'), at)).toEqual({ mark, color, text: de });
  });

  it('has an example of every state of a landing', () => {
    const shown = new Set(examples.landings.map((e) => e.landing.state));
    expect(Object.keys(WORDS.landings).filter((state) => !shown.has(state))).toEqual([]);
  });

  it('has the word of every kind', () => {
    for (const { kind, en, de } of examples.kinds) {
      const key = `kit.pool.kind.${kind}` as keyof typeof poolTexts.en;
      expect([first({ kind }).kind, poolTexts.en[key], poolTexts.de[key]]).toEqual([kind, en, de]);
    }
    expect(examples.kinds).toHaveLength(Object.keys(poolTexts.en).filter((key) => key.startsWith('kit.pool.kind.')).length);
  });

  it('carries the words of a time as the kit says them', () => {
    expect(coreTexts.en).toMatchObject(WORDS.ago.en);
    expect(coreTexts.de).toMatchObject(WORDS.ago.de);
  });
});

describe('poolTexts', () => {
  it('has every text in both languages, with the same holes', () => {
    const holes = (text: string) => [...text.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort();
    expect(Object.keys(poolTexts.de).sort()).toEqual(Object.keys(poolTexts.en).sort());
    for (const [key, text] of Object.entries(poolTexts.en)) {
      expect(holes(poolTexts.de[key as keyof typeof poolTexts.de]), key).toEqual(holes(text));
    }
  });
});
