// A page in the background asks for nothing: nobody looks at it. When the person comes back, what it shows is as fresh as
// if they had never left, by one ask of each loop, not by one for every turn it left out.
//
// `hidden` is true for a tab behind another one, a minimised window and a phone that is locked. A window that only lost
// the focus is seen.

/** What this file needs of a document. */
export interface VisibleDocument {
  readonly hidden: boolean;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/**
 * Resolves at once while the page is seen, otherwise when it is seen again. For a loop that sleeps by itself: any number
 * of loops can wait, and each goes on.
 */
export function whenVisible(doc: VisibleDocument = document): Promise<void> {
  if (!doc.hidden) return Promise.resolve();
  return new Promise((resolve) => {
    const seen = (): void => {
      if (doc.hidden) return;
      doc.removeEventListener('visibilitychange', seen);
      resolve();
    };
    doc.addEventListener('visibilitychange', seen);
  });
}

/**
 * Runs `ask` every `ms` while the page is seen, the first time after `ms`. A page that comes back runs it at once when a
 * turn was due meanwhile, and otherwise when it is due. The next turn is counted from the end of the last one, so a slow
 * answer never meets the next ask; one that fails does not end the loop. Returns what ends it (the cleanup of an
 * `$effect`).
 */
export function everyWhileVisible(ms: number, ask: () => unknown, doc: VisibleDocument = document): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = Date.now() + ms;
  let asking = false;
  let ended = false;

  function plan(): void {
    clearTimeout(timer);
    if (ended || asking || doc.hidden) return;
    // Never longer than one turn: a clock that was set back would otherwise stop the loop for as long.
    timer = setTimeout(() => void turn(), Math.min(ms, Math.max(0, due - Date.now())));
  }

  async function turn(): Promise<void> {
    asking = true;
    try {
      await ask();
    } finally {
      asking = false;
      due = Date.now() + ms;
      plan();
    }
  }

  doc.addEventListener('visibilitychange', plan);
  plan();
  return () => {
    ended = true;
    clearTimeout(timer);
    doc.removeEventListener('visibilitychange', plan);
  };
}

/**
 * Of several asks for the same thing only the newest counts: an older answer that comes later is dropped. Call the gate
 * when an ask starts; what it returns says, once the answer is there, whether it is still the newest.
 *
 *     const newest = latestWins();
 *     async function load() {
 *       const current = newest();
 *       const answer = await hub.load();
 *       if (current()) shown = answer;
 *     }
 */
export function latestWins(): () => () => boolean {
  let last = 0;
  return () => {
    last += 1;
    const mine = last;
    return () => mine === last;
  };
}
