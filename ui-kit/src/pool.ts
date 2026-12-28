// The pool of machines, the part that needs no page: what the hub's route says (`appkit_hub::pool`), read as data from
// outside; what a machine shows, in words; when to ask again. `PoolPanel.svelte` draws it.
//
// The panel shows and starts nothing. A number the engine does not say is unknown here too: never 0, never worked out.
//
// Sign, colour and word of a state, the order of the lines and all texts are data (`pool.words.json`), and
// `pool.examples.json` holds machines with the text expected of each line: an app that cannot use this file (its page is
// no Svelte, its hub no Rust) takes both and shows the same.

import { ago, formatNumber, type AgoKey, type Dictionary } from './i18n';
import WORDS from './pool.words.json';

export type PoolState = 'online' | 'asleep' | 'offline' | 'unknown';
/** `ok`, `empty` (nobody set up a pool), or why there is no new list. `unreachable` is the page's own: no answer. */
export type PoolStatus = 'ok' | 'empty' | 'unavailable' | 'unsupported' | 'timeout' | 'failed' | 'unreachable';

export interface PoolRun {
  what?: string;
  repo?: string;
  sha?: string;
  since?: string;
}

export interface PoolResult {
  verdict: string;
  repo?: string;
  sha?: string;
  at?: string;
}

export interface PoolMachine {
  id: string;
  label: string;
  kind?: 'local' | 'wsl' | 'ssh';
  state: PoolState;
  /** Runs at once, and how many of them are taken and free; missing: not known. */
  slots?: number;
  busy?: number;
  free?: number;
  /** Runs that wait for a place. */
  waiting?: number;
  capabilities: readonly string[];
  cpuPercent?: number;
  memFreeMb?: number;
  current?: PoolRun;
  last: readonly PoolResult[];
  runs7d?: number;
  green7d?: number;
}

/** A commit that waits to land. A phone is not told `repo`, `sha` and `reason`. */
export interface PoolLanding {
  /** A state of `pool.words.json` (`landings`), `unknown`, or a word a newer engine says. */
  state: string;
  risk?: 'low' | 'normal' | 'high';
  repo?: string;
  sha?: string;
  since?: string;
  /** What it waits for, or why it did not land: a sentence of the engine, in English. */
  reason?: string;
}

export interface PoolLandings {
  entries: readonly PoolLanding[];
  /** How many more wait than `entries` has. */
  more: number;
  /** The list, or a part of it, could not be read. */
  unread: boolean;
}

export interface PoolUnread {
  /** The list as a whole. */
  list: boolean;
  /** How many of its entries were left out. */
  entries: number;
}

export interface PoolAnswer {
  status: PoolStatus;
  /** The machines are those of an earlier answer. */
  stale: boolean;
  /** When the list was read (ms since 1970). */
  fetched: number | null;
  /** When a new ask is worth it (seconds). */
  again: number;
  machines: readonly PoolMachine[];
  /** What the engine could not read of the list of machines; missing: nothing, or an engine that does not say it. */
  unread?: PoolUnread;
  /** What waits to land; missing: an engine without that list. */
  landings?: PoolLandings;
}

const STATES: readonly PoolState[] = ['online', 'asleep', 'offline', 'unknown'];
const STATUSES: readonly PoolStatus[] = ['ok', 'empty', 'unavailable', 'unsupported', 'timeout', 'failed'];
/**
 * The page asks no more often than `least` (seconds), whatever the answer says, and at least once an hour; `usual` where
 * the answer does not say it. `unreachable`: the app itself gave no answer, asking it again reaches no machine.
 */
const AGAIN = { least: 5, usual: 60, most: 3600, unreachable: 15 } as const;

type Raw = Readonly<Record<string, unknown>>;
const raw = (value: unknown): Raw => (typeof value === 'object' && value !== null ? (value as Raw) : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const word = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;

/** `value` without its entries that are missing, so that a missing field is no field. */
function present<T extends object>(value: { [K in keyof T]: T[K] | undefined }): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

function machineOf(value: unknown): PoolMachine | null {
  const m = raw(value);
  const id = word(m['id']);
  if (id === undefined) return null;
  const load = raw(m['load']);
  const stats = raw(m['stats']);
  const now = raw(m['current']);
  const current = present<PoolRun>({
    what: word(now['what']),
    repo: word(now['repo']),
    sha: word(now['sha']),
    since: word(now['since']),
  });
  const kind = m['kind'];
  return present<PoolMachine>({
    id,
    label: word(m['label']) ?? id,
    kind: kind === 'local' || kind === 'wsl' || kind === 'ssh' ? kind : undefined,
    state: STATES.find((s) => s === m['state']) ?? 'unknown',
    slots: count(m['slots']),
    busy: count(m['busy']),
    free: count(m['free']),
    waiting: count(m['waiting']),
    capabilities: list(m['capabilities']).flatMap((c) => word(c) ?? []),
    cpuPercent: count(load['cpu_percent']),
    memFreeMb: count(load['mem_free_mb']),
    current: Object.keys(current).length > 0 ? current : undefined,
    last: list(m['last']).flatMap((entry) => {
      const r = raw(entry);
      const verdict = word(r['verdict']);
      return verdict === undefined
        ? []
        : [present<PoolResult>({ verdict, repo: word(r['repo']), sha: word(r['sha']), at: word(r['at']) })];
    }),
    runs7d: count(stats['runs_7d']),
    green7d: count(stats['green_7d']),
  });
}

function landingsOf(value: unknown): PoolLandings | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const l = raw(value);
  return {
    entries: list(l['entries']).flatMap((entry) => {
      const e = raw(entry);
      const state = word(e['state']);
      const risk = e['risk'];
      return state === undefined
        ? []
        : [
            present<PoolLanding>({
              state,
              risk: risk === 'low' || risk === 'normal' || risk === 'high' ? risk : undefined,
              repo: word(e['repo']),
              sha: word(e['sha']),
              since: word(e['since']),
              reason: word(e['reason']),
            }),
          ];
    }),
    more: count(l['more']) ?? 0,
    unread: l['unread'] === true,
  };
}

/** The answer of the route, or `null` when it is none (another program answered, a newer schema). */
export function poolFrom(value: unknown): PoolAnswer | null {
  const doc = raw(value);
  if (doc['kind'] !== 'hub.pool' || doc['schema'] !== 1) return null;
  const seen = new Set<string>();
  const fetched = count(doc['fetched']);
  const unreadRaw = raw(doc['unread']);
  const landings = landingsOf(doc['landings']);
  const unread: PoolUnread = { list: unreadRaw['list'] === true, entries: count(unreadRaw['entries']) ?? 0 };
  return {
    ...(unread.list || unread.entries > 0 ? { unread } : {}),
    ...(landings === undefined ? {} : { landings }),
    status: STATUSES.find((s) => s === doc['status']) ?? 'failed',
    stale: doc['stale'] === true,
    fetched: fetched === undefined ? null : fetched * 1000,
    again: Math.min(AGAIN.most, Math.max(AGAIN.least, count(doc['again']) ?? AGAIN.usual)),
    machines: list(doc['machines']).flatMap((entry) => {
      const machine = machineOf(entry);
      if (machine === null || seen.has(machine.id)) return [];
      seen.add(machine.id);
      return [machine];
    }),
  };
}

/** What the page shows when the route did not answer: the list of before, marked old. */
export function poolUnreachable(before: PoolAnswer | null): PoolAnswer {
  const machines = before?.machines ?? [];
  return {
    status: 'unreachable',
    stale: machines.length > 0,
    fetched: before?.fetched ?? null,
    ...(before?.unread === undefined ? {} : { unread: before.unread }),
    ...(before?.landings === undefined ? {} : { landings: before.landings }),
    again: AGAIN.unreachable,
    machines,
  };
}

/**
 * No place left. The engine's number says it; without one, a run on the machine does. An open chat (`chat`) takes no
 * place.
 */
export function isOccupied(machine: PoolMachine): boolean {
  if (machine.free !== undefined) return machine.free === 0;
  return machine.current !== undefined && machine.current.what !== 'chat';
}

/** The words of the panel, under `kit.pool.`: an app with the panel spreads them into its dictionaries. */
export const poolTexts = WORDS.texts satisfies Record<string, Dictionary>;

export type PoolKey = keyof (typeof poolTexts)['en'];
/** Looks a text up in the app's dictionary and fills its holes (`lookup`). */
export type PoolText = (key: PoolKey | AgoKey, params?: Record<string, string | number>) => string;

type RowKey = 'places' | 'waiting' | 'running' | 'load' | 'last' | 'week' | 'can';

/** One line of a machine: what it is about, and what is so. */
export interface PoolRow {
  key: RowKey;
  label: string;
  value: string;
}

/** What a machine is shown as: its state, and `occupied` for one that is awake and has no place left. */
const shown = (machine: PoolMachine): keyof typeof WORDS.states =>
  machine.state === 'online' && isOccupied(machine) ? 'occupied' : machine.state;

/** The mark of a state, beside its word: the colour is never the only sign. */
export function poolMark(machine: PoolMachine): string {
  return WORDS.states[shown(machine)].mark;
}

/** The colour of the mark, the name of a token of `tokens.css` without its dashes (`ok`, `warn`, `bad`, `muted`). */
export function poolColor(machine: PoolMachine): string {
  return WORDS.states[shown(machine)].color;
}

/** The word of a state. */
export function poolStateWord(machine: PoolMachine, t: PoolText): string {
  return t(`kit.pool.state.${shown(machine)}`);
}

const joined = (parts: readonly (string | undefined)[]): string => parts.filter((p) => p !== undefined).join(', ');

/** The time since `at`, in a sentence; nothing for a time that is none. */
function past(
  key: 'kit.pool.since' | 'kit.pool.ago',
  at: string | undefined,
  t: PoolText,
  now: number,
): string | undefined {
  const then = at === undefined ? Number.NaN : Date.parse(at);
  return Number.isNaN(then) ? undefined : t(key, { ago: ago(t, now - then) });
}

type LandingState = keyof typeof WORDS.landings;
const isLandingState = (state: string): state is LandingState => Object.hasOwn(WORDS.landings, state);

/** Whether there is something to show of what waits to land. */
export function poolLands(answer: PoolAnswer): boolean {
  const l = answer.landings;
  return l !== undefined && (l.entries.length > 0 || l.more > 0 || l.unread);
}

/** Mark, colour (a token, as of a machine) and line of a commit that waits to land. */
export function poolLandingLine(
  landing: PoolLanding,
  t: PoolText,
  now: number,
): { mark: string; color: string; text: string } {
  const { state, repo, sha, risk, since, reason } = landing;
  const look = isLandingState(state) ? WORDS.landings[state] : WORDS.states.unknown;
  const said = isLandingState(state) || state === 'unknown' ? t(`kit.pool.landing.${state}`) : state;
  const text = joined([
    said,
    repo,
    sha?.slice(0, 7),
    risk === 'high' ? t('kit.pool.landing.high') : undefined,
    past('kit.pool.since', since, t, now),
    reason,
  ]);
  return { mark: look.mark, color: look.color, text };
}

/** The lines of a machine, only those there is something to say in, in the order of `rows`; `now` in ms since 1970. */
export function poolRows(machine: PoolMachine, t: PoolText, lang: string, now: number): PoolRow[] {
  const said = new Map<string, PoolRow>();
  const add = (key: PoolRow['key'], value: string): void => {
    if (value !== '') said.set(key, { key, label: t(`kit.pool.${key}`), value });
  };
  const { free, slots, current, last } = machine;
  if (free !== undefined) {
    add('places', slots === undefined ? t('kit.pool.places_free', { free }) : t('kit.pool.places_of', { free, slots }));
  } else if (machine.state === 'online') {
    add('places', t('kit.pool.places_unknown'));
  }
  if (machine.waiting !== undefined && machine.waiting > 0) add('waiting', String(machine.waiting));
  if (current !== undefined) {
    const what =
      current.what === 'busy' ? t('kit.pool.running_busy') : current.what === 'chat' ? t('kit.pool.running_chat') : current.what;
    add('running', joined([what, current.repo, current.sha?.slice(0, 7), past('kit.pool.since', current.since, t, now)]));
  }
  add(
    'load',
    joined([
      machine.cpuPercent === undefined ? undefined : t('kit.pool.cpu', { n: machine.cpuPercent }),
      machine.memFreeMb === undefined
        ? undefined
        : t('kit.pool.memory', { n: formatNumber(lang, Math.round(machine.memFreeMb / 102.4) / 10) }),
    ]),
  );
  const newest = last[0];
  if (newest !== undefined) {
    add('last', joined([newest.verdict, newest.repo, newest.sha?.slice(0, 7), past('kit.pool.ago', newest.at, t, now)]));
  }
  if (machine.runs7d !== undefined) {
    const runs = machine.runs7d;
    const green = machine.green7d;
    add('week', green === undefined ? t('kit.pool.week_runs', { runs }) : t('kit.pool.week_green', { runs, green }));
  }
  add('can', machine.capabilities.join(', '));
  return WORDS.rows.flatMap((key) => said.get(key) ?? []);
}

/** What is said above the list; '' when all is well. */
export function poolNote(answer: PoolAnswer, t: PoolText): string {
  const { status, unread } = answer;
  const lost =
    unread === undefined
      ? ''
      : unread.list
        ? t('kit.pool.unread.list')
        : t('kit.pool.unread.entries', { n: unread.entries });
  // A broken list says it better than "no list": there is one, and it is the person's to mend.
  const why = status === 'ok' || (status === 'failed' && lost !== '') ? '' : t(`kit.pool.status.${status}`);
  return [why, answer.stale ? t('kit.pool.stale') : '', lost].filter((part) => part !== '').join(' ');
}
