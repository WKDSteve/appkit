<script lang="ts">
  // The box "Update automatically" for the options of an app (`autoUpdate.ts`). It asks when it is shown, not before,
  // and saves with the click, like the other boxes of the options. hub-desktop is the updater; the sentence under the
  // box says when it installs, or why the box is locked or does nothing.
  import { onMount } from 'svelte';
  import {
    autoUpdateLocked,
    autoUpdateOf,
    autoUpdateText,
    type AutoUpdate,
    type AutoUpdateChange,
    type AutoUpdateLabels,
  } from './autoUpdate';

  let {
    ask,
    send,
    labels,
    id = 'kit-auto-update',
  }: {
    /** `GET` of the route: `() => client.json(client.route('auto-update'))`. */
    ask: () => Promise<unknown>;
    /** `POST` of the route; it answers the same document. */
    send: (change: AutoUpdateChange) => Promise<unknown>;
    labels: AutoUpdateLabels;
    /** The id of the sentence under the box. One box per page needs none. */
    id?: string;
  } = $props();

  let view = $state.raw<AutoUpdate | null>(null);
  let asked = $state(false);
  let failed = $state('');
  let box: HTMLInputElement | undefined = $state();
  let gone = false;
  /** What the person last chose and the hub does not know yet. A second click while one is saved is not lost. */
  let wanted: boolean | null = null;
  let saving = false;

  const ticked = $derived(view !== null && (view.own || view.all));

  onMount(() => {
    void read();
    return () => (gone = true);
  });

  async function read(): Promise<void> {
    const answer = await ask().then(autoUpdateOf, () => null);
    if (gone) return;
    view = answer;
    asked = true;
  }

  async function choose(on: boolean): Promise<void> {
    wanted = on;
    if (saving) return;
    saving = true;
    failed = '';
    while (wanted !== null && !gone) {
      const own: boolean = wanted;
      wanted = null;
      const answer = await send({ own }).then(autoUpdateOf, () => null);
      if (gone) return;
      if (answer) {
        view = answer;
      } else {
        wanted = null;
        failed = labels.notSaved;
      }
    }
    saving = false;
    // The box shows what is saved, also after a refusal: the value it is given may be the one it had before.
    if (box) box.checked = ticked;
  }
</script>

<div class="kit-auto-update" data-auto-update={view?.state}>
  {#if view}
    <label>
      <input
        bind:this={box}
        type="checkbox"
        checked={ticked}
        disabled={autoUpdateLocked(view)}
        aria-describedby={id}
        onchange={(e) => void choose(e.currentTarget.checked)}
      />
      {labels.box}
    </label>
    <p {id} class="kit-auto-update-text">{autoUpdateText(view, labels)}</p>
  {:else}
    <p class="kit-auto-update-text" role="status">{asked ? labels.notRead : labels.reading}</p>
  {/if}
  <!-- Always there: a live region that appears with its text is not reliably read out. -->
  <p class="kit-auto-update-failed" role="alert">{failed}</p>
</div>

<style>
  .kit-auto-update {
    max-inline-size: 70ch;
  }
  label {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-block-size: 28px;
  }
  input {
    flex: none;
    inline-size: 20px;
    block-size: 20px;
    margin: 2px;
  }
  p {
    margin: 0;
  }
  .kit-auto-update-text {
    color: var(--muted);
  }
  .kit-auto-update-failed {
    color: var(--bad);
  }
  @media (pointer: coarse) {
    label {
      min-block-size: 44px;
    }
  }
</style>
