<script lang="ts" module>
  /** What a phone shows of its request; the states of `appkit_mobile::pairing::PairView`. */
  export type PairView =
    | { readonly state: 'none' | 'denied' | 'gone' }
    | { readonly state: 'waiting' | 'confirm'; readonly name: string; readonly number: string };

  /** Who does the asking: the shell of the app, or the page itself in a browser. */
  export interface PairAsker {
    /** What is open, without asking the hub: after a restart. */
    kept(): Promise<PairView>;
    /**
     * Ask the hub to pair this phone under `name`; `address` is what was typed, when the view asks for one. It rejects
     * with `{ kind: 'bad_address' }` for a text that is no tailnet name (`HubAddress::typed` of appkit-mobile) and
     * `{ kind: 'unreachable' }` when nothing answers there.
     */
    ask(name: string, address?: string): Promise<PairView>;
    /** How the open request stands. */
    check(): Promise<PairView>;
    /**
     * The person's answer to the question about `number`, the one shown; yes keeps the pairing. `false`: that question
     * is not open any more, nothing changed, and `kept` says what is.
     */
    confirm(yes: boolean, number: string): Promise<boolean>;
    cancel(): Promise<void>;
  }

  /** The field for the PC's name, for an app: a page asks the hub it came from and has none. */
  export interface PairAddress {
    /** The address of an earlier pairing, else empty. */
    initial: string;
    label: string;
    /** An example, shown in the empty field. */
    example: string;
    /** Where the name is found: the Tailscale app on the phone, in its list of devices. */
    hint: string;
    /** Not a tailnet name. */
    bad: string;
    /** A name, but nothing answers there. */
    unreachable: string;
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
  import { onMount, tick } from 'svelte';

  let {
    asker,
    words,
    name = '',
    address,
    interval = 2500,
    onpaired,
  }: {
    asker: PairAsker;
    words: PairAskWords;
    /** What the name field starts with. */
    name?: string;
    /** Given: the view asks for the PC's name. */
    address?: PairAddress;
    /** How often an open request is asked about, in milliseconds (the hub takes two seconds at least). */
    interval?: number;
    /** The pairing is kept: the app goes on. */
    onpaired: () => void;
  } = $props();

  const uid = $props.id();

  let view = $state<PairView>({ state: 'none' });
  let typed = $state('');
  let where = $state('');
  let addressError = $state('');
  let addressField = $state<HTMLInputElement>();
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
    where = address?.initial ?? '';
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
    void act(async () => {
      addressError = '';
      try {
        show(await asker.ask(given, address ? where.trim() : undefined));
      } catch (error) {
        const kind = (error as { kind?: unknown } | null)?.kind;
        if (!address || (kind !== 'bad_address' && kind !== 'unreachable')) throw error;
        addressError = kind === 'bad_address' ? address.bad : address.unreachable;
        // The field's error is read where the focus lands.
        await tick();
        addressField?.focus();
      }
    });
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
      {#if address}
        <label for="{uid}-address">{address.label}</label>
        <input
          id="{uid}-address"
          type="text"
          inputmode="url"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          maxlength="260"
          required
          placeholder={address.example}
          aria-invalid={addressError !== ''}
          aria-describedby={addressError === '' ? `${uid}-hint` : `${uid}-error ${uid}-hint`}
          bind:this={addressField}
          bind:value={where}
          oninput={() => (addressError = '')}
        />
        {#if addressError !== ''}
          <p id="{uid}-error" class="error">{addressError}</p>
        {/if}
        <p id="{uid}-hint" class="hint">{address.hint}</p>
      {/if}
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
  .hint {
    color: var(--muted);
  }
  .error {
    color: var(--bad);
  }
  input[aria-invalid='true'] {
    border-color: var(--bad);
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
