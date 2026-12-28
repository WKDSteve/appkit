// The tabs a person pinned: which things, in which order, kept in the browser. `TabStrip.svelte` shows them after the
// fixed tabs of the area.

/** A tab: a view of the area, or a thing that was pinned. */
export interface Tab {
  id: string;
  label: string;
  /** Its address in the app (`#view=list`), so that it opens in a window of its own and can be handed on. */
  href: string;
  /** A number beside the name. */
  count?: number;
}

export interface TabStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** An address inside the app: what was kept is never followed anywhere else. */
export const isOwnAddress = (href: string): boolean => /^(#|\?|\/(?![/\\]))/.test(href);

/** Read what was kept. Anything that is no tab is left out, and so is the second of an id. */
export function parseTabs(text: string | null): Tab[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text ?? '');
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out = new Map<string, Tab>();
  for (const one of raw as unknown[]) {
    if (typeof one !== 'object' || one === null) continue;
    const { id, label, href } = one as Record<string, unknown>;
    if (typeof id !== 'string' || typeof label !== 'string' || typeof href !== 'string') continue;
    if (isOwnAddress(href) && !out.has(id)) out.set(id, { id, label, href });
  }
  return [...out.values()];
}

/** The id of a tab in the page; `panel` is the id of the panel that all tabs of the strip fill. */
export const tabId = (panel: string, id: string): string => `${panel}-tab-${encodeURIComponent(id)}`;

/** The attributes of the element that shows the open tab: `<div {...tabPanel('views', current)}>`. */
export const tabPanel = (panel: string, id: string) =>
  ({ id: panel, role: 'tabpanel', 'aria-labelledby': tabId(panel, id) }) as const;

export class PinnedTabs {
  readonly #key: string;
  readonly #store: TabStore | null;
  #list = $state.raw<readonly Tab[]>([]);
  /** The last write was refused: what is kept is older than what is shown. */
  #behind = false;

  constructor(key: string, store: TabStore | null) {
    this.#key = key;
    this.#store = store;
    this.#list = this.#read() ?? [];
  }

  get list(): readonly Tab[] {
    return this.#list;
  }
  has(id: string): boolean {
    return this.#list.some((t) => t.id === id);
  }

  /** Pin a thing at the end; one that is pinned keeps its place and gets the new name and address. */
  pin({ id, label, href }: Tab): void {
    if (!isOwnAddress(href)) throw new Error(`a tab needs an address of the app, not ${href}`);
    const tab = { id, label, href };
    this.#write((list) => (list.some((t) => t.id === id) ? list.map((t) => (t.id === id ? tab : t)) : [...list, tab]));
  }
  unpin(id: string): void {
    this.#write((list) => list.filter((t) => t.id !== id));
  }
  /** Put a tab at a place (from 0) among the pinned ones. */
  move(id: string, to: number): void {
    this.#write((list) => {
      const tab = list.find((t) => t.id === id);
      if (!tab) return list;
      const rest = list.filter((t) => t !== tab);
      const at = Math.max(0, Math.min(to, rest.length));
      return [...rest.slice(0, at), tab, ...rest.slice(at)];
    });
  }

  #read(): Tab[] | null {
    if (this.#behind || !this.#store) return null;
    try {
      return parseTabs(this.#store.getItem(this.#key));
    } catch {
      return null;
    }
  }
  /** From what is kept now, not from what this window saw last: another window may have pinned something. */
  #write(change: (list: readonly Tab[]) => readonly Tab[]): void {
    this.#list = change(this.#read() ?? this.#list);
    if (!this.#store) return;
    try {
      this.#store.setItem(this.#key, JSON.stringify(this.#list));
      this.#behind = false;
    } catch {
      this.#behind = true;
    }
  }
}
