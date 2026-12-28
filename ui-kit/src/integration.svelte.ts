// One place for what an app can hand to another app or to an AI: "create a task from this", "show the rule", "hand it
// over". Instead of a button for each on every tile, an app registers its actions once per kind of target, and three
// ways lead to the same list: the integration button (`IntegrationButton.svelte`, on the target that had the focus
// last), the context menu (the part "Integration") and the command palette. First comes what, then, when an action
// knows more than one way, how.
//
// The kit knows no other app: what was chosen goes to `send`, which the app gives (a route of its hub, the clipboard,
// a file). The three ways are the modes of the contract `wkd-intent/1`.

import { targetChain, type ContextProvider, type ContextRegistry, type ContextTarget } from './contextmenu';
import { fill } from './i18n';
import type { MenuItem } from './menu';
import type { PaletteAction } from './palette';

/** How an action goes on: a filled-in form of the other app, a draft an AI fills in, or a coding agent. */
export type IntegrationMode = 'form' | 'ai-draft' | 'agent';

/** Every mode, in the order the second step offers them. */
export const INTEGRATION_MODES: readonly IntegrationMode[] = ['form', 'ai-draft', 'agent'];

export interface IntegrationAction {
  /** What it is, once per target (`tasks.new`); of two with the same id the one of the innermost target counts. */
  id: string;
  label: string;
  hint?: string;
  /** The ways it knows; one is taken at once, of several the person picks. */
  modes: readonly IntegrationMode[];
}

/** What the person chose: this action, this way, for these targets. */
export interface IntegrationChoice {
  action: IntegrationAction;
  mode: IntegrationMode;
  targets: readonly ContextTarget[];
}

/** The actions for a target; `targets` is the whole selection when the target is part of it. */
export type IntegrationProvider = (
  target: ContextTarget,
  targets: readonly ContextTarget[],
) => readonly IntegrationAction[] | undefined;

/** An action with the targets it would work on. */
export interface IntegrationOffer {
  action: IntegrationAction;
  targets: readonly ContextTarget[];
}

/** Where a menu opens: `open` of `ContextMenu.svelte` takes this. */
export interface IntegrationMenuOptions {
  label: string;
  back?: HTMLElement | null;
  onclose?: () => void;
}

export interface IntegrationOptions {
  /** The registry of the context menu: the actions show there too, under "Integration". */
  registry: ContextRegistry;
  /** Looks a word of the kit up (`kit.integration.*`) in the language of the page. */
  t: (key: string) => string;
  /** What a target is called, for the head of the menu ("Task fix-the-door"). */
  name: (target: ContextTarget) => string;
  /** The targets that are selected right now. */
  selection?: () => readonly ContextTarget[];
  /** Shows a menu: `(items, options) => menu?.open(items, options)` with the page's one `ContextMenu`. */
  open: (items: MenuItem[], options: IntegrationMenuOptions) => unknown;
  /** Takes the choice where it goes. What fails there is said there; the kit does not know the way. */
  send: (choice: IntegrationChoice) => void | Promise<void>;
}

/** Marks the button: the focus on it is the way to the target, not a target. */
export const INTEGRATION_BUTTON = 'data-integration-button';

export class Integration {
  readonly #options: IntegrationOptions;
  #byKind = new Map<string, { providers: Set<IntegrationProvider>; off: () => void }>();
  /** Counts the changes of the providers, so that a page that asks `offers` hears of them. */
  #version = $state(0);
  /** The element that had the focus last and is, or lies in, a target. */
  #last = $state.raw<Element | null>(null);

  constructor(options: IntegrationOptions) {
    this.#options = options;
  }

  /** Register the actions of a kind of target; the returned function takes them away again. */
  provide(kind: string, provider: IntegrationProvider): () => void {
    let entry = this.#byKind.get(kind);
    if (!entry) {
      entry = { providers: new Set(), off: this.#options.registry.provide(kind, this.#contextEntries) };
      this.#byKind.set(kind, entry);
    }
    entry.providers.add(provider);
    this.#version += 1;
    const mine = entry;
    return () => {
      if (!mine.providers.delete(provider)) return;
      if (mine.providers.size === 0) {
        mine.off();
        this.#byKind.delete(kind);
      }
      this.#version += 1;
    };
  }

  /** The actions for a chain of targets (innermost first), each with what it works on. */
  offersOf(chain: readonly ContextTarget[], selection: readonly ContextTarget[]): IntegrationOffer[] {
    void this.#version;
    const seen = new Set<string>();
    const out: IntegrationOffer[] = [];
    for (const target of chain) {
      // Only the innermost target stands for the selection: an action of the view around it works on the view.
      const targets = target === chain[0] && selection.some((s) => same(s, target)) ? selection : [target];
      for (const provider of this.#byKind.get(target.kind)?.providers ?? []) {
        for (const action of provider(target, targets) ?? []) {
          if (seen.has(action.id) || action.modes.length === 0) continue;
          seen.add(action.id);
          out.push({ action, targets });
        }
      }
    }
    return out;
  }

  /**
   * The focus went to `el`. An element without a target around it changes nothing: on the way from a tile to the
   * button the focus passes other controls, and the head of the menu says which target is meant.
   */
  follow(el: Element | null): void {
    if (!el || el.closest(`[${INTEGRATION_BUTTON}], [role="menu"]`)) return;
    if (targetChain(el).chain.length > 0) this.#last = el;
  }

  /** The targets the button works on; none when nothing had the focus yet or the element is gone from the page. */
  get chain(): readonly ContextTarget[] {
    return this.#last?.isConnected ? targetChain(this.#last).chain : [];
  }

  /** The actions of the button right now. */
  get offers(): IntegrationOffer[] {
    return this.offersOf(this.chain, this.#selected);
  }

  /** What the button works on, in words: the name of the target, or how many are selected; empty without one. */
  get about(): string {
    const chain = this.chain;
    const first = chain[0];
    if (!first) return '';
    const selection = this.#selected;
    return this.#aboutOf(selection.some((s) => same(s, first)) ? selection : [first]);
  }

  /**
   * Open the first step on the target that had the focus last (the button, `Mod+I`). Says whether there was anything
   * to open. The focus goes back to `back`, by default to the target.
   */
  openMenu(back?: HTMLElement | null, onclose?: () => void): boolean {
    const offers = this.offers;
    if (offers.length === 0) return false;
    const to = back ?? (this.#last instanceof HTMLElement ? this.#last : null);
    this.#options.open([{ kind: 'section', label: this.about }, ...this.#items(offers, to)], {
      label: this.#options.t('kit.integration.title'),
      back: to,
      onclose,
    });
    return true;
  }

  /** The same actions for the palette: "Integration: Create a task", with the target as the second line. */
  paletteActions(): PaletteAction[] {
    const back = this.#last instanceof HTMLElement ? this.#last : null;
    return this.offers.map(({ action, targets }) => ({
      key: `integration:${action.id}`,
      label: `${this.#options.t('kit.integration.title')}: ${action.label}`,
      hint: this.#aboutOf(targets),
      run: () => this.choose({ action, targets }, back),
    }));
  }

  /** An action was chosen: with one way it is sent, with several the second step asks how. */
  choose({ action, targets }: IntegrationOffer, back?: HTMLElement | null): void | Promise<void> {
    const only = action.modes.length === 1 ? action.modes[0] : undefined;
    if (only) return this.#options.send({ action, mode: only, targets });
    const { t } = this.#options;
    const ways = INTEGRATION_MODES.filter((mode) => action.modes.includes(mode)).map(
      (mode): MenuItem => ({
        kind: 'action',
        id: mode,
        label: t(`kit.integration.mode.${mode}`),
        hint: t(`kit.integration.mode.${mode}.hint`),
        onselect: () => void this.#options.send({ action, mode, targets }),
      }),
    );
    this.#options.open([{ kind: 'section', label: `${action.label}: ${this.#aboutOf(targets)}` }, ...ways], {
      label: action.label,
      back,
    });
  }

  get #selected(): readonly ContextTarget[] {
    return this.#options.selection?.() ?? [];
  }

  #aboutOf(targets: readonly ContextTarget[]): string {
    const [first] = targets;
    if (targets.length === 1 && first) return this.#options.name(first);
    return fill(this.#options.t('kit.integration.selected'), { n: targets.length });
  }

  #items(offers: readonly IntegrationOffer[], back?: HTMLElement | null): MenuItem[] {
    return offers.map((offer) => ({
      kind: 'action',
      id: `integration.${offer.action.id}`,
      // The dots say that a question follows.
      label: offer.action.modes.length > 1 ? `${offer.action.label} …` : offer.action.label,
      hint: offer.action.hint,
      onselect: () => void this.choose(offer, back),
    }));
  }

  /**
   * The part of the context menu. It stands once, with the actions of every target around the pointer: the innermost
   * target that has a provider writes it, the others leave it to that one.
   */
  #contextEntries: ContextProvider = (target, env) => {
    if (target !== env.chain.find((t) => this.#byKind.has(t.kind))) return undefined;
    const offers = this.offersOf(env.chain, env.selection);
    if (offers.length === 0) return undefined;
    return [
      { kind: 'separator' },
      { kind: 'section', label: this.#options.t('kit.integration.title') },
      ...this.#items(offers),
      { kind: 'separator' },
    ];
  };
}

const same = (a: ContextTarget, b: ContextTarget): boolean => a.kind === b.kind && a.id === b.id;
