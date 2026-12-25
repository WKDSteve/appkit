// The pool of machines, the part that needs no page: what the hub's route says (`appkit_hub::pool`), read as data from
// outside; what a machine shows, in words; when to ask again. `PoolPanel.svelte` draws it.
//
// The panel shows and starts nothing. A number the engine does not say is unknown here too: never 0, never worked out.

import { ago, formatNumber, type AgoKey, type Dictionary } from './i18n';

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

export interface PoolAnswer {
  status: PoolStatus;
  /** The machines are those of an earlier answer. */
  stale: boolean;
  /** When the list was read (ms since 1970). */
  fetched: number | null;
  /** When a new ask is worth it (seconds). */
  again: number;
  machines: readonly PoolMachine[];
}

const STATES: readonly PoolState[] = ['online', 'asleep', 'offline', 'unknown'];
const STATUSES: readonly PoolStatus[] = ['ok', 'empty', 'unavailable', 'unsupported', 'timeout', 'failed'];
/** The page asks no more often than this (seconds), whatever the answer says, and at least once an hour. */
const AGAIN = { least: 5, usual: 15, most: 3600 } as const;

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

/** The answer of the route, or `null` when it is none (another program answered, a newer schema). */
export function poolFrom(value: unknown): PoolAnswer | null {
  const doc = raw(value);
  if (doc['kind'] !== 'hub.pool' || doc['schema'] !== 1) return null;
  const seen = new Set<string>();
  const fetched = count(doc['fetched']);
  return {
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
    again: AGAIN.usual,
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
export const poolTexts = {
  en: {
    'kit.pool.title': 'Machines',
    'kit.pool.list': 'Machines of the pool',
    'kit.pool.refresh': 'Read again',
    'kit.pool.loading': 'Reading the machines ...',
    'kit.pool.read': 'Read {ago} ago',
    'kit.pool.read_again': 'Machines read again.',
    'kit.pool.state.online': 'awake',
    'kit.pool.state.occupied': 'busy',
    'kit.pool.state.asleep': 'asleep',
    'kit.pool.state.offline': 'not reachable',
    'kit.pool.state.unknown': 'state not known',
    'kit.pool.kind.local': 'this computer',
    'kit.pool.kind.wsl': 'Linux on this computer',
    'kit.pool.kind.ssh': 'over the network',
    'kit.pool.places': 'Places',
    'kit.pool.places_of': '{free} of {slots} free',
    'kit.pool.places_free': '{free} free',
    'kit.pool.places_unknown': 'not known',
    'kit.pool.waiting': 'Waiting',
    'kit.pool.running': 'Running',
    'kit.pool.running_busy': 'something, not known what',
    'kit.pool.running_chat': 'an open chat (takes no place)',
    'kit.pool.since': 'for {ago}',
    'kit.pool.load': 'Load',
    'kit.pool.cpu': 'CPU {n} %',
    'kit.pool.memory': '{n} GB of memory free',
    'kit.pool.last': 'Last run',
    'kit.pool.ago': '{ago} ago',
    'kit.pool.week': 'Seven days',
    'kit.pool.week_runs': '{runs} runs',
    'kit.pool.week_green': '{runs} runs, {green} green',
    'kit.pool.can': 'Can',
    'kit.pool.stale': 'The list below is the last one that was read.',
    'kit.pool.status.empty': 'No machine is set up. The machines of testing.nvim appear here once its list names some.',
    'kit.pool.status.unavailable': 'testing.nvim is not on this computer, so there is no list of machines.',
    'kit.pool.status.unsupported': 'The testing.nvim on this computer is too old to list the machines.',
    'kit.pool.status.timeout': 'The machines took too long to answer.',
    'kit.pool.status.failed': 'testing.nvim gave no list of machines.',
    'kit.pool.status.unreachable': 'The app does not answer.',
  },
  de: {
    'kit.pool.title': 'Rechner',
    'kit.pool.list': 'Rechner im Pool',
    'kit.pool.refresh': 'Neu lesen',
    'kit.pool.loading': 'Lese die Rechner ...',
    'kit.pool.read': 'Gelesen vor {ago}',
    'kit.pool.read_again': 'Rechner neu gelesen.',
    'kit.pool.state.online': 'wach',
    'kit.pool.state.occupied': 'belegt',
    'kit.pool.state.asleep': 'schläft',
    'kit.pool.state.offline': 'nicht erreichbar',
    'kit.pool.state.unknown': 'Zustand unbekannt',
    'kit.pool.kind.local': 'dieser Rechner',
    'kit.pool.kind.wsl': 'Linux auf diesem Rechner',
    'kit.pool.kind.ssh': 'über das Netz',
    'kit.pool.places': 'Plätze',
    'kit.pool.places_of': '{free} von {slots} frei',
    'kit.pool.places_free': '{free} frei',
    'kit.pool.places_unknown': 'unbekannt',
    'kit.pool.waiting': 'Wartend',
    'kit.pool.running': 'Läuft',
    'kit.pool.running_busy': 'etwas, unbekannt was',
    'kit.pool.running_chat': 'ein offener Chat (belegt keinen Platz)',
    'kit.pool.since': 'seit {ago}',
    'kit.pool.load': 'Last',
    'kit.pool.cpu': 'CPU {n} %',
    'kit.pool.memory': '{n} GB Speicher frei',
    'kit.pool.last': 'Letzter Lauf',
    'kit.pool.ago': 'vor {ago}',
    'kit.pool.week': 'Sieben Tage',
    'kit.pool.week_runs': '{runs} Läufe',
    'kit.pool.week_green': '{runs} Läufe, {green} grün',
    'kit.pool.can': 'Kann',
    'kit.pool.stale': 'Die Liste darunter ist die zuletzt gelesene.',
    'kit.pool.status.empty': 'Kein Rechner ist eingerichtet. Die Rechner von testing.nvim erscheinen hier, sobald seine Liste welche nennt.',
    'kit.pool.status.unavailable': 'testing.nvim ist nicht auf diesem Rechner, darum gibt es keine Liste der Rechner.',
    'kit.pool.status.unsupported': 'Das testing.nvim auf diesem Rechner ist zu alt, um die Rechner aufzulisten.',
    'kit.pool.status.timeout': 'Die Rechner haben zu lange nicht geantwortet.',
    'kit.pool.status.failed': 'testing.nvim gab keine Liste der Rechner.',
    'kit.pool.status.unreachable': 'Die App antwortet nicht.',
  },
} as const satisfies Record<string, Dictionary>;

export type PoolKey = keyof (typeof poolTexts)['en'];
/** Looks a text up in the app's dictionary and fills its holes (`lookup`). */
export type PoolText = (key: PoolKey | AgoKey, params?: Record<string, string | number>) => string;

/** One line of a machine: what it is about, and what is so. */
export interface PoolRow {
  key: 'places' | 'waiting' | 'running' | 'load' | 'last' | 'week' | 'can';
  label: string;
  value: string;
}

/** The mark of a state, beside its word: the colour is never the only sign. */
export function poolMark(machine: PoolMachine): string {
  if (machine.state === 'online') return isOccupied(machine) ? '◼' : '●';
  return { asleep: '◐', offline: '✕', unknown: '?' }[machine.state];
}

/** The word of a state: a machine that is awake and has no place left is busy. */
export function poolStateWord(machine: PoolMachine, t: PoolText): string {
  return t(`kit.pool.state.${machine.state === 'online' && isOccupied(machine) ? 'occupied' : machine.state}`);
}

const joined = (parts: readonly (string | undefined)[]): string => parts.filter((p) => p !== undefined).join(', ');

/** The lines of a machine, only those there is something to say in; `now` in ms since 1970. */
export function poolRows(machine: PoolMachine, t: PoolText, lang: string, now: number): PoolRow[] {
  const rows: PoolRow[] = [];
  const add = (key: PoolRow['key'], value: string): void => {
    if (value !== '') rows.push({ key, label: t(`kit.pool.${key}`), value });
  };
  /** The time since `at`, in a sentence; nothing for a time that is none. */
  const past = (key: 'kit.pool.since' | 'kit.pool.ago', at: string | undefined): string | undefined => {
    const then = at === undefined ? Number.NaN : Date.parse(at);
    return Number.isNaN(then) ? undefined : t(key, { ago: ago(t, now - then) });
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
    add('running', joined([what, current.repo, current.sha?.slice(0, 7), past('kit.pool.since', current.since)]));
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
    add('last', joined([newest.verdict, newest.repo, newest.sha?.slice(0, 7), past('kit.pool.ago', newest.at)]));
  }
  if (machine.runs7d !== undefined) {
    const runs = machine.runs7d;
    const green = machine.green7d;
    add('week', green === undefined ? t('kit.pool.week_runs', { runs }) : t('kit.pool.week_green', { runs, green }));
  }
  add('can', machine.capabilities.join(', '));
  return rows;
}

/** What is said above the list; '' when all is well. */
export function poolNote(answer: PoolAnswer, t: PoolText): string {
  if (answer.status === 'ok') return '';
  const why = t(`kit.pool.status.${answer.status}`);
  return answer.stale ? `${why} ${t('kit.pool.stale')}` : why;
}
