<script lang="ts" module>
  /** The words of the view, from the app's dictionary. */
  export interface PairRequestWords {
    /** The heading of the section. */
    title: string;
    /** No request waits. */
    empty: string;
    /** Where a request comes from and how long it still waits; `sender` is null when nothing names it. */
    about: (sender: string | null, seconds: number) => string;
    /** The label of a request's field: type the number the phone `name` shows. */
    numberLabel: (name: string) => string;
    accept: string;
    deny: string;
    /** After the right number: the person answers the phone's question with it. */
    accepted: (number: string) => string;
    /** After a wrong one, with the tries left. */
    wrong: (left: number) => string;
    /** Wrong once too often: the request is gone. */
    closed: string;
    denied: string;
    /** Too many denials: no new requests for so long. */
    paused: (seconds: number) => string;
    resume: string;
    /** The list of devices is full. */
    full: string;
    /** This phone's key is paired already. */
    known: string;
    /** The request is not there any more. */
    gone: string;
    failed: string;
  }
</script>

<script lang="ts">
  // The requests of phones that ask to be paired without a code, on the page of the PC (the app puts it into its
  // settings of devices, and it asks the hub only while it is there). The number is never shown before the person has
  // typed it right: the list of the hub does not have it. A hub without these routes, or a page that is not the PC's,
  // shows nothing.
  import { onMount } from 'svelte';
  import { ApiError, type HubClient } from './client';
  import {
    approvePairRequest,
    denyPairRequest,
    listPairRequests,
    resumePairRequests,
    type PairRequest,
  } from './pair-requests';

  let {
    client,
    words,
    interval = 3000,
    onpaired = () => {},
  }: {
    client: HubClient<unknown>;
    words: PairRequestWords;
    /** How often the hub is asked for the list, in milliseconds. */
    interval?: number;
    /** A request was approved: the app may look at its list of devices again (the phone appears when it fetches). */
    onpaired?: () => void;
  } = $props();

  const uid = $props.id();

  let requests = $state<readonly PairRequest[]>([]);
  let pausedSeconds = $state<number | null>(null);
  let shown = $state(true);
  /** What came of the last thing the person did; `good` only for an accepted number. */
  let result = $state<{ text: string; good: boolean } | null>(null);
  let busy = $state(false);
  const typed = $state<Record<string, string>>({});

  /** Counts the questions, so that a late answer does not put back what is gone. */
  let asked = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let alive = false;

  async function refresh(): Promise<void> {
    const mine = ++asked;
    try {
      const list = await listPairRequests(client);
      if (mine !== asked) return;
      requests = list.requests;
      pausedSeconds = list.pausedSeconds;
      shown = true;
    } catch (error) {
      if (mine !== asked) return;
      // Not there for this page: an older hub, or a device. Anything else is tried again.
      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) shown = false;
    }
  }

  async function poll(): Promise<void> {
    if (!document.hidden) await refresh();
    if (alive) timer = setTimeout(() => void poll(), interval);
  }

  onMount(() => {
    alive = true;
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  });

  function failure(error: unknown): string {
    const code = error instanceof ApiError ? error.code : '';
    if (code === 'devices_full') return words.full;
    if (code === 'device_known') return words.known;
    if (code === 'no_request') return words.gone;
    return words.failed;
  }

  /** One thing at a time; the list is asked again after it. */
  async function act(work: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    result = null;
    try {
      await work();
    } catch (error) {
      result = { text: failure(error), good: false };
    } finally {
      await refresh();
      busy = false;
    }
  }

  function accept(event: SubmitEvent, id: string): void {
    event.preventDefault();
    const field = (event.currentTarget as HTMLFormElement).querySelector('input');
    const number = (typed[id] ?? '').replace(/\s/g, '');
    if (!/^\d{6}$/.test(number)) return;
    void act(async () => {
      const decision = await approvePairRequest(client, id, number);
      typed[id] = '';
      if (decision.status === 'approved') {
        result = { text: words.accepted(decision.number), good: true };
        onpaired();
      } else if (decision.status === 'wrong') {
        result = { text: words.wrong(decision.left), good: false };
        field?.focus();
      } else {
        result = { text: words.closed, good: false };
      }
    });
  }

  function deny(id: string): void {
    void act(async () => {
      await denyPairRequest(client, id);
      result = { text: words.denied, good: false };
    });
  }

  function resume(): void {
    void act(() => resumePairRequests(client));
  }
</script>

{#if shown}
  <section class="pair-requests" aria-labelledby="{uid}-title">
    <h3 id="{uid}-title">{words.title}</h3>
    <p class="result" class:good={result?.good} role="status">{result?.text ?? ''}</p>
    {#if pausedSeconds !== null}
      <p class="paused">
        {words.paused(pausedSeconds)}
        <button type="button" disabled={busy} onclick={resume}>{words.resume}</button>
      </p>
    {/if}
    {#each requests as r (r.request)}
      <form onsubmit={(e) => accept(e, r.request)}>
        <p class="who"><strong>{r.name}</strong> <span>{words.about(r.sender, r.seconds)}</span></p>
        <label for="{uid}-{r.request}">{words.numberLabel(r.name)}</label>
        <div class="entry">
          <input
            id="{uid}-{r.request}"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            spellcheck="false"
            maxlength="7"
            pattern={"\\d{3} ?\\d{3}"}
            required
            bind:value={typed[r.request]}
          />
          <button type="submit" disabled={busy}>{words.accept}</button>
          <button type="button" disabled={busy} onclick={() => deny(r.request)}>{words.deny}</button>
        </div>
      </form>
    {:else}
      <p class="empty">{words.empty}</p>
    {/each}
  </section>
{/if}

<style>
  .pair-requests {
    display: grid;
    gap: 0.6rem;
  }
  h3,
  p {
    margin: 0;
  }
  .result:empty {
    display: none;
  }
  .result {
    font-size: 1.35rem;
    font-weight: 600;
    color: var(--bad);
  }
  .result.good {
    color: var(--ok);
  }
  form {
    display: grid;
    gap: 0.35rem;
    padding: 0.6rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .who span,
  .empty {
    color: var(--muted);
  }
  .entry {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }
  input {
    inline-size: 8ch;
    min-block-size: 24px;
    padding: 0.2rem 0.5rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    font-family: var(--mono);
    font-size: max(1.25rem, var(--font-size));
    letter-spacing: 0.15em;
    box-sizing: content-box;
  }
  button {
    min-inline-size: 24px;
    min-block-size: 24px;
    padding: 0.2rem 0.8rem;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    cursor: pointer;
  }
  button:disabled {
    color: var(--muted);
    cursor: progress;
  }
  @media (pointer: coarse) {
    input,
    button {
      min-block-size: 44px;
    }
  }
</style>
