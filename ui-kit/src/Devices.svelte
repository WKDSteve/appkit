<script lang="ts" module>
  import type { PairRequestWords } from './PairRequests.svelte';

  /** The words of the view, from the app's dictionary. */
  export interface DeviceWords {
    /** The heading of the list of paired devices. */
    title: string;
    empty: string;
    /** What stands under a device's name: its level, when it was paired and last seen (seconds since 1970). */
    about: (level: string, paired: number, lastUsed: number | null) => string;
    remove: string;
    /** The name of a device's button for a screen reader. */
    removeNamed: (name: string) => string;
    /** The question before a device is removed. */
    ask: (name: string) => string;
    keep: string;
    removed: (name: string) => string;
    failed: string;
    /** The requests above the list. */
    requests: PairRequestWords;
  }
</script>

<script lang="ts">
  // The devices of the hub on the page of the PC: the requests of phones that ask to be paired, and under them the
  // paired devices, each with "Remove" behind a question. A hub without these routes, or a page that is not the PC's,
  // shows nothing.
  import { onMount } from 'svelte';
  import { ApiError, type HubClient } from './client';
  import { listDevices, removeDevice, type Device } from './devices';
  import PairRequests from './PairRequests.svelte';

  let {
    client,
    words,
    interval = 3000,
  }: {
    client: HubClient<unknown>;
    words: DeviceWords;
    /** How often the hub is asked, in milliseconds. */
    interval?: number;
  } = $props();

  const uid = $props.id();

  let devices = $state<readonly Device[] | null>(null);
  let shown = $state(true);
  let note = $state('');
  /** The device the question is about. */
  let asking = $state<Device | null>(null);
  let dialog = $state<HTMLDialogElement>();
  let heading = $state<HTMLElement>();
  let busy = $state(false);

  /** Counts the questions, so that a late answer does not put back what is gone. */
  let asked = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let alive = false;

  async function refresh(): Promise<void> {
    const mine = ++asked;
    try {
      const list = await listDevices(client);
      if (mine !== asked) return;
      devices = list;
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

  function ask(device: Device): void {
    note = '';
    asking = device;
    dialog?.showModal();
  }

  async function remove(): Promise<void> {
    const device = asking;
    dialog?.close();
    if (!device || busy) return;
    busy = true;
    try {
      await removeDevice(client, device.id);
      note = words.removed(device.name);
    } catch (error) {
      // Gone already is what was wanted.
      note = error instanceof ApiError && error.code === 'unknown_device' ? words.removed(device.name) : words.failed;
    } finally {
      await refresh();
      busy = false;
      // Its button is gone with it.
      heading?.focus();
    }
  }
</script>

{#if shown}
  <div class="devices">
    <PairRequests {client} words={words.requests} {interval} onpaired={() => void refresh()} />
    <section aria-labelledby="{uid}-title">
      <h3 id="{uid}-title" tabindex="-1" bind:this={heading}>{words.title}</h3>
      {#if devices !== null}
        <ul>
          {#each devices as d (d.id)}
            <li>
              <div>
                <strong>{d.name}</strong>
                <span>{words.about(d.level, d.paired, d.lastUsed)}</span>
              </div>
              <button type="button" disabled={busy} aria-label={words.removeNamed(d.name)} onclick={() => ask(d)}>
                {words.remove}
              </button>
            </li>
          {:else}
            <li class="empty">{words.empty}</li>
          {/each}
        </ul>
      {/if}
      <p class="note" role="status">{note}</p>
    </section>
    <dialog bind:this={dialog} aria-labelledby="{uid}-ask" onclose={() => (asking = null)}>
      <p id="{uid}-ask">{asking ? words.ask(asking.name) : ''}</p>
      <div class="answers">
        <!-- The first button takes the focus: keeping is the safe answer. -->
        <button type="button" onclick={() => dialog?.close()}>{words.keep}</button>
        <button type="button" class="danger" onclick={() => void remove()}>{words.remove}</button>
      </div>
    </dialog>
  </div>
{/if}

<style>
  .devices,
  section {
    display: grid;
    gap: 0.6rem;
  }
  .devices {
    gap: 1.5rem;
  }
  h3,
  p,
  ul {
    margin: 0;
    padding: 0;
  }
  ul {
    list-style: none;
    display: grid;
    gap: 0.35rem;
  }
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.6rem;
    padding: 0.6rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  li div {
    display: grid;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }
  li span,
  .empty {
    color: var(--muted);
  }
  .note {
    min-block-size: 1.5em;
  }
  dialog {
    max-inline-size: min(30rem, 90vw);
    padding: 1rem;
    background: var(--surface);
    color: inherit;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow-wrap: anywhere;
  }
  dialog::backdrop {
    background: var(--backdrop);
  }
  .answers {
    display: flex;
    justify-content: flex-end;
    gap: 0.6rem;
    margin-block-start: 1rem;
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
  .danger {
    border-color: var(--bad);
    color: var(--bad);
  }
  button:disabled {
    color: var(--muted);
    cursor: progress;
  }
  @media (pointer: coarse) {
    button {
      min-block-size: 44px;
    }
  }
</style>
