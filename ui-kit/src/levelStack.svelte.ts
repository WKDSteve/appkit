// The levels of a narrow page: a list, the entry that was opened from it, something of that entry. One is seen at a
// time (`Levels.svelte`). Each is an entry of the browser's history with an address of its own, so the gesture and the
// key that go back on a phone do what the button in the head does: they are the same step.
import { hasPairing, readRoute, routeHash, type Route } from './route';

/** A level above the first: which one, and the thing it shows. Plain data: it is kept in the history. */
export interface Level {
  /** What sort of level ("task"): the app draws it by this. */
  kind: string;
  id: string;
  title: string;
}

export interface LevelHistory {
  readonly state: unknown;
  pushState(data: unknown, unused: string, url?: string | URL | null): void;
  replaceState(data: unknown, unused: string, url?: string | URL | null): void;
  back(): void;
}
export interface LevelWindow {
  readonly history: LevelHistory;
  readonly location: { pathname: string; search: string; hash: string };
  addEventListener(type: 'popstate', listener: () => void): void;
  removeEventListener(type: 'popstate', listener: () => void): void;
}

export interface LevelsOptions {
  /** The address of a stack (`[]` is the first level): enough for a new page to open the same place. */
  toRoute: (levels: readonly Level[]) => Route;
  /** The stack an address names, with every level under the last; empty for the first level. */
  fromRoute: (route: Record<string, string>) => readonly Level[];
}

/** What stands in the history: marked, and `under` says how many entries below it are of this stack. */
interface Entry {
  appkitLevels: 1;
  levels: Level[];
  under: number;
}

function isLevel(value: unknown): value is Level {
  if (typeof value !== 'object' || value === null) return false;
  const { kind, id, title } = value as Record<string, unknown>;
  return typeof kind === 'string' && typeof id === 'string' && typeof title === 'string';
}
function entryOf(value: unknown): Entry | null {
  if (typeof value !== 'object' || value === null) return null;
  const { appkitLevels, levels, under } = value as Record<string, unknown>;
  if (appkitLevels !== 1 || !Array.isArray(levels) || !levels.every(isLevel)) return null;
  return typeof under === 'number' ? { appkitLevels: 1, levels, under } : null;
}

export class LevelStack {
  readonly #window: LevelWindow;
  readonly #options: LevelsOptions;
  #levels = $state.raw<readonly Level[]>([]);
  #under = 0;
  /** A step back is on its way: the browser takes it after the click, and a second click would leave the page. */
  #going = false;

  constructor(options: LevelsOptions, win: LevelWindow = window) {
    this.#options = options;
    this.#window = win;
    this.#read();
  }

  /** The levels above the first, the one that is seen last; empty when the first is seen. */
  get levels(): readonly Level[] {
    return this.#levels;
  }
  get top(): Level | null {
    return this.#levels.at(-1) ?? null;
  }

  /** Follow the browser (back, forward, an address that was typed). Returns what ends it. */
  start(): () => void {
    const read = () => this.#read();
    this.#window.addEventListener('popstate', read);
    return () => this.#window.removeEventListener('popstate', read);
  }

  /** One level deeper. The level that is seen already is not opened a second time. */
  open({ kind, id, title }: Level): void {
    const top = this.top;
    if (top?.kind === kind && top.id === id) return;
    this.#under += 1;
    this.#set([...this.#levels, { kind, id, title }], 'push');
  }
  /**
   * One level back. By the history where the level below is the entry before this one; a page that was opened at a
   * deep level (a link, a notice) has none, and the level below takes the place of this one.
   */
  back(): void {
    if (this.#levels.length === 0) return;
    if (this.#going) return;
    if (this.#under > 0) {
      this.#going = true;
      this.#window.history.back();
    } else this.#set(this.#levels.slice(0, -1), 'replace');
  }
  /** Another title for the level that is seen (the thing was renamed, or its name came later than its address). */
  rename(title: string): void {
    const top = this.top;
    if (top && top.title !== title) this.#set([...this.#levels.slice(0, -1), { ...top, title }], 'replace');
  }

  #read(): void {
    this.#going = false;
    const { history, location } = this.#window;
    const entry = entryOf(history.state);
    if (entry) {
      this.#levels = entry.levels;
      this.#under = entry.under;
      return;
    }
    // The address is a pairing's: it is not read, and not written over.
    if (hasPairing(location.hash)) return;
    this.#under = 0;
    this.#set([...this.#options.fromRoute(readRoute(location.hash))], 'replace');
  }
  #set(levels: Level[], how: 'push' | 'replace'): void {
    this.#levels = levels;
    const { history, location } = this.#window;
    const entry: Entry = { appkitLevels: 1, levels, under: this.#under };
    const url = hasPairing(location.hash)
      ? undefined
      : `${location.pathname}${location.search}${routeHash(this.#options.toRoute(levels))}`;
    if (how === 'push') history.pushState(entry, '', url);
    else history.replaceState(entry, '', url);
  }
}
