// A field of the status bar (`StatusBar.svelte`) and what of it is told aloud.
import type { Snippet } from 'svelte';

export type StatusTone = 'ok' | 'busy' | 'warn' | 'error';

export interface StatusField {
  id: string;
  /** What the field is about ("Hub"): its name in front of the text for a screen reader, and of its popover. */
  label: string;
  /** What it says now ("12 s ago"). */
  text: string;
  /** A mark before the text. It is only a mark: the text says the same. */
  tone?: StatusTone;
  hint?: string;
  /** Opens at the field, by a press or by the keyboard. */
  popover?: Snippet<[() => void]>;
  /** Instead of a popover: what a press does (the options, a view). */
  onselect?: () => void;
  /** At the far end of the bar; the help has its place there, last, in every view. */
  end?: boolean;
  /**
   * The field renews itself: `ask` runs every `every` milliseconds, the first time after that time, and never while
   * the page is hidden. What it finds comes back as a new `text`.
   */
  refresh?: { every: number; ask: () => unknown };
  /**
   * What the person has to know now ("Not saved", "Another device changed this"), told once when it appears or
   * changes. Leave it out, or empty, while there is nothing; a field that only counts on has none.
   */
  say?: string;
}

/**
 * Keeps what was told: gives what is new, in the order of the fields, and forgets a field that has nothing to say any
 * more, so that the same thing is told again when it happens again.
 */
export class StatusNews {
  #told = new Map<string, string>();

  fresh(fields: readonly StatusField[]): string[] {
    const news: string[] = [];
    const now = new Map<string, string>();
    for (const { id, say } of fields) {
      if (say === undefined || say === '') continue;
      now.set(id, say);
      if (this.#told.get(id) !== say) news.push(say);
    }
    this.#told = now;
    return news;
  }
}
