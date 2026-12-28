// What a person arranged in the shell of an app (`Shell.svelte`): whether the rail shows names or icons, and per view
// which panel is open, how wide it is and which of its sections are folded. Plain functions over one text in the
// browser's storage; nothing here knows the page.

/** The two panels beside the content: the side bar (left) and the panel on the right. */
export type ShellPart = 'side' | 'aside';

/** The three forms of the shell, by the width it has itself (not the window). */
export type ShellWidth = 'wide' | 'medium' | 'narrow';

/** What is kept of one view; a field that is not there means: as the view starts. */
export interface ViewPlaces {
  side?: boolean;
  aside?: boolean;
  /** The widths in pixels, of the wide form. */
  sideSize?: number;
  asideSize?: number;
  /** The sections of the side bar that somebody opened or folded, by their id. */
  sections?: Readonly<Record<string, boolean>>;
}

/** What is kept of one app. */
export interface ShellPlaces {
  /** The rail shows its icons only. */
  icons: boolean;
  views: Readonly<Record<string, ViewPlaces>>;
}

/** The narrowest and the widest a panel gets, in pixels (the page caps it further, so that the content keeps room). */
export const SHELL_SIZES: Readonly<Record<ShellPart, { min: number; max: number }>> = {
  side: { min: 160, max: 480 },
  aside: { min: 240, max: 720 },
};

export const NO_PLACES: ShellPlaces = { icons: false, views: {} };

/** A width inside the limits of its panel. */
export function clampSize(part: ShellPart, px: number): number {
  const { min, max } = SHELL_SIZES[part];
  return Math.round(Math.min(max, Math.max(min, px)));
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isSize = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function parseView(raw: Record<string, unknown>): ViewPlaces {
  const out: ViewPlaces = {};
  if (typeof raw.side === 'boolean') out.side = raw.side;
  if (typeof raw.aside === 'boolean') out.aside = raw.aside;
  if (isSize(raw.sideSize)) out.sideSize = clampSize('side', raw.sideSize);
  if (isSize(raw.asideSize)) out.asideSize = clampSize('aside', raw.asideSize);
  if (isRecord(raw.sections)) {
    const kept = Object.entries(raw.sections).filter((e): e is [string, boolean] => typeof e[1] === 'boolean');
    if (kept.length > 0) out.sections = Object.fromEntries(kept);
  }
  return out;
}

/** The places kept in the browser; what is not one is left out (a broken text gives none). */
export function parsePlaces(text: string | null): ShellPlaces {
  let raw: unknown;
  try {
    raw = text ? JSON.parse(text) : null;
  } catch {
    return NO_PLACES;
  }
  if (!isRecord(raw)) return NO_PLACES;
  const views = isRecord(raw.views)
    ? Object.fromEntries(
        Object.entries(raw.views)
          .filter((e): e is [string, Record<string, unknown>] => isRecord(e[1]))
          .map(([id, v]) => [id, parseView(v)]),
      )
    : {};
  return { icons: raw.icons === true, views };
}

/** What is kept of view `id` (nothing yet: an empty record). */
export function placesOf(places: ShellPlaces, id: string): ViewPlaces {
  return Object.hasOwn(places.views, id) ? (places.views[id] as ViewPlaces) : {};
}

/** The places with `change` applied to view `id`; a field set to `undefined` is forgotten. */
export function withView(places: ShellPlaces, id: string, change: { [K in keyof ViewPlaces]: ViewPlaces[K] | undefined }): ShellPlaces {
  const next = Object.fromEntries(
    Object.entries({ ...placesOf(places, id), ...change }).filter(([, v]) => v !== undefined),
  ) as ViewPlaces;
  return { ...places, views: Object.fromEntries([...Object.entries(places.views).filter(([k]) => k !== id), [id, next]]) };
}

/**
 * The surface that gets the focus next (F6, back with Shift): the one after `current` in `order`, going round. With no
 * surface focused it is the first (the last, going back); an empty order has none.
 */
export function nextSurface<T>(order: readonly T[], current: T | undefined, back: boolean): T | undefined {
  const at = current === undefined ? -1 : order.indexOf(current);
  if (at < 0) return back ? order.at(-1) : order[0];
  return order[(at + (back ? -1 : 1) + order.length) % order.length];
}
