<script lang="ts">
  // A choice of an emoji by its name: a search box, a choice of a group, and the emojis as buttons. The picker writes
  // nothing itself: a choice is handed to the app (`onpick`), which writes its field as if it was typed. The data come
  // with `loadEmojis` when the picker opens. The keys: Down from the search box to the first emoji, the arrow keys,
  // Home and End between the emojis (eight to a row), Enter or Space chooses, Escape or a click beside it closes.
  import { tick } from 'svelte';
  import { closeOnBackdrop } from './backdrop';
  import { loadEmojis, searchEmojis, type EmojiData, type EmojiEntry, type EmojiLang, type EmojiPickerLabels } from './emoji';
  import { fill } from './i18n';

  let {
    open,
    lang,
    labels,
    onpick,
    onclose,
  }: {
    open: boolean;
    /** The language of the names and keywords. */
    lang: EmojiLang;
    labels: EmojiPickerLabels;
    onpick: (emoji: string) => void;
    onclose: () => void;
  } = $props();

  /** The emojis in a row: the keys Up and Down move by as many. */
  const COLUMNS = 8;
  /** The most hits of a search drawn at once. A group is drawn whole: the largest has about 400 emojis, and the
   * search could not reach the rest of it by browsing. */
  const MAX_HITS = 200;

  let dialog: HTMLDialogElement | undefined = $state();
  let input: HTMLInputElement | undefined = $state();
  let grid: HTMLElement | undefined = $state();
  let query = $state('');
  let group = $state(0);
  let data = $state.raw<EmojiData | null>(null);
  let failed = $state(false);
  /** The emoji that takes the Tab key into the list (a roving tab stop). */
  let at = $state(0);

  const searching = $derived(query.trim() !== '');
  const hits = $derived.by((): EmojiEntry[] => {
    if (!data) return [];
    return searching ? searchEmojis(data.emojis, query) : data.emojis.filter((e) => e.group === group);
  });
  const shown = $derived(searching ? hits.slice(0, MAX_HITS) : hits);

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) {
      query = '';
      at = 0;
      dialog.showModal();
      input?.focus();
      void load();
    }
    if (!open && dialog.open) dialog.close();
  });

  async function load(): Promise<void> {
    failed = false;
    try {
      const got = await loadEmojis(lang);
      data = got;
      if (!got.groups.some((g) => g.group === group)) group = got.groups[0]?.group ?? 0;
    } catch {
      failed = true;
    }
  }

  function pick(entry: EmojiEntry): void {
    onpick(entry.emoji);
    dialog?.close();
  }

  async function focusAt(index: number): Promise<void> {
    at = Math.max(0, Math.min(index, shown.length - 1));
    await tick();
    grid?.querySelectorAll<HTMLButtonElement>('button')[at]?.focus();
  }

  function searchKey(e: KeyboardEvent): void {
    if (e.key === 'ArrowDown' && shown.length > 0) {
      e.preventDefault();
      void focusAt(0);
    }
  }

  function gridKey(e: KeyboardEvent, index: number): void {
    const last = shown.length - 1;
    const to =
      e.key === 'ArrowRight'
        ? Math.min(index + 1, last)
        : e.key === 'ArrowLeft'
          ? Math.max(index - 1, 0)
          : e.key === 'ArrowDown'
            ? Math.min(index + COLUMNS, last)
            : e.key === 'ArrowUp'
              ? index - COLUMNS
              : e.key === 'Home'
                ? 0
                : e.key === 'End'
                  ? last
                  : null;
    if (to === null) return;
    e.preventDefault();
    // Up from the first row goes back to the search box.
    if (to < 0) input?.focus();
    else void focusAt(to);
  }
</script>

<dialog
  bind:this={dialog}
  class="emoji-picker"
  aria-label={labels.title}
  use:closeOnBackdrop
  onclose={() => {
    if (!dialog?.open) onclose();
  }}
>
  {#if open}
    <header>
      <h2>{labels.title}</h2>
      <button type="button" class="close" aria-label={labels.close} onclick={() => dialog?.close()}>×</button>
    </header>
    <div class="bar">
      <label>
        <span>{labels.search}</span>
        <input
          bind:this={input}
          bind:value={query}
          type="search"
          spellcheck="false"
          autocomplete="off"
          maxlength="64"
          onkeydown={searchKey}
          oninput={() => (at = 0)}
        />
      </label>
      {#if data && !searching}
        <label>
          <span>{labels.group}</span>
          <select bind:value={group} onchange={() => (at = 0)}>
            {#each data.groups as g (g.group)}
              <option value={g.group}>{g.name}</option>
            {/each}
          </select>
        </label>
      {/if}
    </div>
    <p class="state" role="status">
      {#if failed}
        {labels.failed}
      {:else if !data}
        {labels.loading}
      {:else if shown.length === 0}
        {labels.none}
      {:else if hits.length > shown.length}
        {fill(labels.more, { n: shown.length })}
      {:else}
        {fill(labels.count, { n: shown.length })}
      {/if}
    </p>
    {#if shown.length > 0}
      <ul class="emojis" aria-label={labels.list} bind:this={grid}>
        {#each shown as entry, i (entry.emoji)}
          <li>
            <button
              type="button"
              tabindex={i === at ? 0 : -1}
              aria-label={entry.label}
              title={entry.label}
              onclick={() => pick(entry)}
              onkeydown={(e) => gridKey(e, i)}
              onfocus={() => (at = i)}><span aria-hidden="true">{entry.emoji}</span></button
            >
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</dialog>

<style>
  dialog {
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    padding: 0.75rem 1rem 1rem;
    width: min(26rem, calc(100vw - 2rem));
    max-height: min(34rem, calc(100vh - 4rem));
    box-sizing: border-box;
  }
  dialog[open] {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  dialog::backdrop {
    background: var(--backdrop);
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  h2 {
    margin: 0;
    font-size: 1.1rem;
  }
  .close {
    background: none;
    border: 0;
    color: var(--muted);
    font-size: 1.4rem;
    line-height: 1;
    cursor: pointer;
    border-radius: var(--radius);
    min-width: 24px;
    min-height: 24px;
  }
  .bar {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 0.5rem;
  }
  .bar label {
    display: grid;
    gap: 0.15rem;
    font-size: 0.8rem;
    color: var(--muted);
  }
  input,
  select {
    box-sizing: border-box;
    width: 100%;
    background: var(--surface-2);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 0.35rem 0.5rem;
    font: inherit;
    /* Not below 16 px: iOS Safari zooms into the page when a smaller field takes the focus. */
    font-size: max(1rem, var(--font-size));
  }
  .state {
    margin: 0;
    font-size: 0.8rem;
    color: var(--muted);
  }
  .emojis {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(8, 1fr);
    gap: 0.15rem;
    overflow-y: auto;
    min-height: 0;
  }
  .emojis button {
    width: 100%;
    aspect-ratio: 1;
    min-height: 24px;
    font-size: 1.35rem;
    line-height: 1;
    background: none;
    border: 1px solid transparent;
    border-radius: var(--radius);
    cursor: pointer;
  }
  .emojis button:hover {
    background: var(--accent-soft);
  }
  @media (pointer: coarse) {
    .emojis button {
      min-height: 44px;
    }
  }
</style>
