// "Update automatically" of an app, as data: what its hub answers on `auto-update` (`appkit_hub::auto_update`) and the
// words for it. `AutoUpdateBox.svelte` shows it. Plain functions, no DOM.
//
// The updater is hub-desktop alone: the box is one setting it reads, and an app never installs anything by itself.

/** `ready`; hub-desktop is not installed; the file of the choice cannot be used; this machine has no folder for it. */
export type AutoUpdateState = 'ready' | 'no_hub' | 'broken' | 'no_folder';

export interface AutoUpdate {
  /** The box of this app. */
  own: boolean;
  /** The box of hub-desktop for every app: then this one is updated whatever its own box says. */
  all: boolean;
  /** The person was told once, by any app of the family, that updates can come by themselves. */
  hintShown: boolean;
  state: AutoUpdateState;
}

/** What a person changes, one thing at a time: the body of the POST. */
export type AutoUpdateChange = { own: boolean } | { hint_shown: true };

const STATES: readonly unknown[] = ['ready', 'no_hub', 'broken', 'no_folder'];

/** What the hub answered; `null` for an answer of another shape, so that no box is shown as clear by mistake. */
export function autoUpdateOf(doc: unknown): AutoUpdate | null {
  if (typeof doc !== 'object' || doc === null) return null;
  const { own, all, hint_shown: hintShown, state } = doc as Record<string, unknown>;
  if (typeof own !== 'boolean' || typeof all !== 'boolean' || typeof hintShown !== 'boolean') return null;
  if (!STATES.includes(state)) return null;
  return { own, all, hintShown, state: state as AutoUpdateState };
}

/** Whether the app still has to say once that updates can come by themselves: `AutoUpdateLabels.hint`. */
export function autoUpdateHintDue(view: AutoUpdate | null): boolean {
  return view !== null && view.state === 'ready' && !view.hintShown && !view.own && !view.all;
}

/** Whether the person can change the box: not while hub-desktop updates every app, nor when no choice can be kept. */
export function autoUpdateLocked(view: AutoUpdate): boolean {
  return view.all || view.state === 'broken' || view.state === 'no_folder';
}

export interface AutoUpdateLabels {
  box: string;
  /** When an update is installed. */
  when: string;
  all: string;
  noHub: string;
  broken: string;
  noFolder: string;
  reading: string;
  notRead: string;
  notSaved: string;
  hint: string;
}

/** The words from the texts of the kit (`kit.auto_update.*`). */
export function autoUpdateLabels(t: (key: string) => string): AutoUpdateLabels {
  const k = (name: string): string => t(`kit.auto_update.${name}`);
  return {
    box: k('box'),
    when: k('when'),
    all: k('all'),
    noHub: k('no_hub'),
    broken: k('broken'),
    noFolder: k('no_folder'),
    reading: k('reading'),
    notRead: k('not_read'),
    notSaved: k('not_saved'),
    hint: k('hint'),
  };
}

/** The sentence under the box: why it cannot be changed or does nothing, else when an update is installed. */
export function autoUpdateText(view: AutoUpdate, labels: AutoUpdateLabels): string {
  if (view.state === 'broken') return labels.broken;
  if (view.state === 'no_folder') return labels.noFolder;
  if (view.state === 'no_hub') return labels.noHub;
  return view.all ? labels.all : labels.when;
}
