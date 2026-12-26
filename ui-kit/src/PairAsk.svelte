<script lang="ts" module>
  /** What a phone shows of its request; the states of `appkit_mobile::pairing::PairView`. */
  export type PairView =
    | { readonly state: 'none' | 'denied' | 'gone' }
    | { readonly state: 'waiting' | 'confirm'; readonly name: string; readonly number: string };

  /** Who does the asking: the shell of the app, or the page itself in a browser. */
  export interface PairAsker {
    /** What is open, without asking the hub: after a restart. */
    kept(): Promise<PairView>;
    /** Ask the hub to pair this phone under `name`. */
    ask(name: string): Promise<PairView>;
    /** How the open request stands. */
    check(): Promise<PairView>;
    /**
     * The person's answer to the question about `number`, the one shown; yes keeps the pairing. `false`: that question
     * is not open any more, nothing changed, and `kept` says what is.
     */
    confirm(yes: boolean, number: string): Promise<boolean>;
    cancel(): Promise<void>;
  }

  /** The words of the view, from the app's dictionary. */
  export interface PairAskWords {
    title: string;
    nameLabel: string;
    ask: string;
    /** Above the number. */
    numberTitle: string;
    /** Where on the PC it is typed: the app, its settings, its devices. */
    where: string;
    /** The second way on the PC, for a person there only over the network: the command. */
    command: string;
    cancel: string;
    /** "Did your PC accept this number?" */
    question: string;
    yes: string;
    no: string;
    /** After no: the new keys are gone, an earlier pairing stays, and the device is removed on the PC. */
    refused: string;
    denied: string;
    gone: string;
    failed: string;
  }
</script>

<script lang="ts">
  // Pairing without a code on the phone: ask, show the number, and after the approval ask the person whether their PC
  // accepted it. Only their yes keeps the pairing.
  import { onMount } from 'svelte';

  let {
    asker,
    words,
    name = '',
    interval = 2500,
    onpaired,
  }: {
    asker: PairAsker;
    words: PairAskWords;
    /** What the name field starts with. */
    name?: string;
    /** How often an open request is asked about, in milliseconds (the hub takes two seconds at least). */
    interval?: number;
    /** The pairing is kept: the app goes on. */
    onpaired: () => void;
  } = $props();

  const uid = $props.id();

  let view = $state<PairView>({ state: 'none' });
  let typed = $state('');
  let note = $state('');
  let busy = $state(false);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let alive = false;

  function show(next: PairView): void {
    view = next;
    if (next.state === 'denied') note = words.denied;
    if (next.state === 'gone') note = words.gone;
  }

  async function poll(): Promise<void> {
    if (!busy && !document.hidden && view.state === 'waiting') {
      try {
        const next = await asker.check();
        // What the person did meanwhile counts.
        if (!busy && view.state === 'waiting') show(next);
        note = next.state === 'waiting' || next.state === 'confirm' ? '' : note;
      } catch {
        // The network: the request stays, and is asked about again.
        note = words.failed;
      }
    }
    if (alive) timer = setTimeout(() => void poll(), interval);
  }

  onMount(() => {
    alive = true;
    typed = name;
    void act(async () => show(await asker.kept())).then(() => poll());
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  });

  async function act(work: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    note = '';
    try {
      await work();
    } catch {
      note = words.failed;
    } finally {
      busy = false;
    }
  }

  function ask(event: SubmitEvent): void {
    event.preventDefault();
    const given = typed.trim();
    if (given === '') return;
    void act(async () => show(await asker.ask(given)));
  }

  function answer(yes: boolean, number: string): void {
    void act(async () => {
      if (!(await asker.confirm(yes, number))) {
        show(await asker.kept());
        return;
      }
      view = { state: 'none' };
      if (yes) onpaired();
      else note = words.refused;
    });
  }

  function cancel(): void {
    void act(async () => {
      await asker.cancel();
      view = { state: 'none' };
    });
  }
</script>

<section class="pair-ask" aria-labelledby="{uid}-title">
  <h3 id="{uid}-title">{words.title}</h3>
  <p class="note" role="status">{note}</p>
  {#if view.state === 'waiting'}
    <p>{words.numberTitle}</p>
    <p class="number">{view.number.slice(0, 3)} {view.number.slice(3)}</p>
    <p>{words.where}</p>
    <p class="command">{words.command}</p>
    <button type="button" disabled={busy} onclick={cancel}>{words.cancel}</button>
  {:else if view.state === 'confirm'}
    <p class="number">{view.number.slice(0, 3)} {view.number.slice(3)}</p>
    <p id="{uid}-question">{words.question}</p>
    <div class="answers" role="group" aria-labelledby="{uid}-question">
      <button type="button" disabled={busy} onclick={() => view.state === 'confirm' && answer(true, view.number)}>{words.yes}</button>
      <button type="button" disabled={busy} onclick={() => view.state === 'confirm' && answer(false, view.number)}>{words.no}</button>
    </div>
  {:else}
    <form onsubmit={ask}>
      <label for="{uid}-name">{words.nameLabel}</label>
      <input id="{uid}-name" type="text" maxlength="40" required autocomplete="off" bind:value={typed} />
      <button type="submit" disabled={busy}>{words.ask}</button>
    </form>
  {/if}
</section>

<style>
  .pair-ask,
  form {
    display: grid;
    gap: 0.6rem;
  }
  h3,
  p {
    margin: 0;
  }
  .note {
    min-block-size: 1.5em;
  }
  .number {
    font-family: var(--mono);
    font-size: 2.5rem;
    font-weight: 600;
    letter-spacing: 0.1em;
  }
  .command {
    font-family: var(--mono);
    color: var(--muted);
  }
  .answers {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.6rem;
  }
  input,
  button {
    min-block-size: 44px;
    padding: 0.3rem 0.8rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  input {
    background: var(--surface);
  }
  button {
    background: var(--surface-2);
    cursor: pointer;
  }
  button:disabled {
    color: var(--muted);
    cursor: progress;
  }
</style>
