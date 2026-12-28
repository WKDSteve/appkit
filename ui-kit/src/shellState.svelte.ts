// The state of the shell of an app: which view is shown and what it announced (its side bar, its panel on the right,
// how both start), what the person arranged, and how wide the shell is. The app makes one `ShellState` and hands it to
// `Shell.svelte`; a view announces itself from inside with `shellOf().show(...)`.

import { getContext, setContext, untrack, type Snippet } from 'svelte';
import {
  clampSize,
  parsePlaces,
  placesOf,
  withView,
  type ShellPart,
  type ShellPlaces,
  type ShellWidth,
  type ViewPlaces,
} from './shell-places';

export { SHELL_SIZES, type ShellPart, type ShellWidth } from './shell-places';
export { isOwnAddress, PinnedTabs, tabId, tabPanel, type Tab, type TabStore } from './pinnedTabs.svelte';
export { shellTexts, type ShellKey } from './shell-words';
export type { StatusField, StatusTone } from './statusField';

/** One area of the app in the rail. */
export interface RailItem {
  id: string;
  label: string;
  icon: Snippet;
  /** The address of the area: the entry is a link then, and a middle click opens it in a new tab. */
  href?: string;
  /** This area is shown now. */
  current?: boolean;
  /** Pressed. With `href` the link leads there by itself; a page that turns its views without one gives this. */
  onselect?: () => void;
}

/** One section of the side bar: a heading that folds, a count beside it, and what is in it. */
export interface ShellSection {
  id: string;
  label: string;
  count?: number;
  /** Folded at the start: `false`. What the person did last goes before it. */
  open?: boolean;
  content: Snippet;
}

/** What a view tells the shell. */
export interface ShellView {
  /** Under this id the panels of the view are remembered. */
  id: string;
  /** The name of the content (the landmark `main`). */
  label?: string;
  side?: {
    label: string;
    sections: readonly ShellSection[];
  };
  aside?: {
    label: string;
    /** Instead of the label at the head of the panel (the id and the state of an entry, say). */
    head?: Snippet;
    content: Snippet;
  };
  /** Which panel is open until the person decides (the side bar is, the panel on the right is not). */
  start?: { side?: boolean; aside?: boolean };
}

/** The part of the browser's storage the shell needs. */
export interface ShellStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const STARTS: Readonly<Record<ShellPart, boolean>> = { side: true, aside: false };
const SHELL = Symbol('appkit-shell');

export class ShellState {
  #places = $state.raw<ShellPlaces>(parsePlaces(null));
  #view = $state.raw<ShellView | null>(null);
  #width = $state<ShellWidth>('wide');
  #drawer = $state<ShellPart | null>(null);
  /** A write was refused: the storage is behind, so it is not read again. */
  #behind = false;
  /** The view the drawer belongs to. */
  #shown: string | null = null;

  /**
   * @param key where the arrangement of this app is kept (`tasks.shell`)
   * @param store the browser's storage, or null (nothing is remembered)
   */
  constructor(
    private readonly key: string,
    private readonly store: ShellStore | null,
  ) {
    this.#places = this.#read() ?? this.#places;
  }

  /** What the shown view announced. */
  get view(): ShellView | null {
    return this.#view;
  }
  get width(): ShellWidth {
    return this.#width;
  }
  /** The rail shows its icons only. */
  get icons(): boolean {
    return this.#places.icons;
  }
  /** The panel that lies over the content (medium and narrow), or null. */
  get drawer(): ShellPart | null {
    const part = this.#drawer;
    return part !== null && this.#view?.[part] !== undefined ? part : null;
  }

  /**
   * A view is shown: called by the view, in an effect, whose clean-up is what this returns
   * (`$effect(() => shellOf().show({ id: 'list', ... }))`). Announced again with the same id (its sections changed), an
   * open drawer stays; another view starts without one.
   */
  show(view: ShellView): () => void {
    // Untracked: the effect of the view must not run again because of what it sets here.
    untrack(() => {
      if (this.#shown !== view.id) this.#drawer = null;
      this.#shown = view.id;
      this.#view = view;
    });
    return () => {
      untrack(() => {
        if (this.#view === view) this.#view = null;
      });
    };
  }

  /** Whether `part` is seen: as a panel beside the content (wide), else as a drawer over it. */
  isOpen(part: ShellPart): boolean {
    const view = this.#view;
    if (view?.[part] === undefined) return false;
    if (this.#width !== 'wide') return this.#drawer === part;
    return placesOf(this.#places, view.id)[part] ?? view.start?.[part] ?? STARTS[part];
  }

  /**
   * Open or close a panel. In the wide form that is remembered for the view; a drawer is for now only. A view may open
   * a panel it announces in the same turn (the entry somebody just chose): it is seen as soon as it is announced.
   */
  set(part: ShellPart, open: boolean): void {
    if (this.#width !== 'wide') {
      if (open) this.#drawer = part;
      else if (this.#drawer === part) this.#drawer = null;
      return;
    }
    this.#keep({ [part]: open });
  }
  toggle(part: ShellPart): void {
    if (this.#view?.[part] !== undefined) this.set(part, !this.isOpen(part));
  }

  /** The width of a panel in pixels, or null while the person never chose one. */
  size(part: ShellPart): number | null {
    const view = this.#view;
    if (view === null) return null;
    return placesOf(this.#places, view.id)[`${part}Size`] ?? null;
  }
  /** Give a panel a width (inside `SHELL_SIZES`), or with null the one it came with. */
  setSize(part: ShellPart, px: number | null): void {
    if (this.#view?.[part] === undefined) return;
    this.#keep({ [`${part}Size`]: px === null ? undefined : clampSize(part, px) });
  }

  sectionOpen(section: ShellSection): boolean {
    const view = this.#view;
    const kept = view === null ? undefined : placesOf(this.#places, view.id).sections;
    return (kept && Object.hasOwn(kept, section.id) ? kept[section.id] : undefined) ?? section.open ?? true;
  }
  setSection(id: string, open: boolean): void {
    const view = this.#view;
    if (view === null) return;
    const rest = Object.entries(placesOf(this.#places, view.id).sections ?? {}).filter(([k]) => k !== id);
    this.#keep({ sections: Object.fromEntries([...rest, [id, open]]) });
  }

  setIcons(icons: boolean): void {
    this.#write((places) => ({ ...places, icons }));
  }

  /** The shell measured itself (`Shell.svelte`). */
  measured(width: ShellWidth): void {
    if (width === this.#width) return;
    this.#width = width;
    if (width === 'wide') this.#drawer = null;
  }

  #keep(change: { [K in keyof ViewPlaces]: ViewPlaces[K] | undefined }): void {
    const id = this.#view?.id;
    if (id !== undefined) this.#write((places) => withView(places, id, change));
  }

  #read(): ShellPlaces | null {
    try {
      const text = this.#behind ? null : (this.store?.getItem(this.key) ?? null);
      return text === null ? null : parsePlaces(text);
    } catch {
      return null;
    }
  }

  /** Changes what is kept, read anew first: another tab of the app may have written meanwhile. */
  #write(change: (places: ShellPlaces) => ShellPlaces): void {
    this.#places = change(this.#read() ?? this.#places);
    try {
      this.store?.setItem(this.key, JSON.stringify(this.#places));
    } catch {
      // Private mode, blocked site data or a full storage: the shell works, it just does not remember.
      this.#behind = true;
    }
  }
}

/** Called by `Shell.svelte`: the views inside find the state with `shellOf`. */
export function provideShell(shell: ShellState): void {
  setContext(SHELL, shell);
}

/** The shell around this component (called while the component starts). Outside a shell it is null. */
export function shellOf(): ShellState | null {
  return getContext<ShellState | undefined>(SHELL) ?? null;
}
