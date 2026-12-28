<script lang="ts">
  // "Machines": the pool of testing.nvim in every app (`pool.ts`): which computers take runs, whether they are awake,
  // how many places are free, what runs and which commits wait to land. It shows and starts nothing. The app hands in how its route is asked
  // (`load`); the panel asks when it opens, again as often as the answer says it is worth it, and only while the page
  // is seen. "Read again" asks at once.
  import { onMount, type Snippet } from 'svelte';
  import { ago } from './i18n';
  import {
    poolColor,
    poolFrom,
    poolLandingLine,
    poolLands,
    poolMark,
    poolNote,
    poolRows,
    poolStateWord,
    poolUnreachable,
    isOccupied,
    type PoolAnswer,
    type PoolMachine,
    type PoolText,
  } from './pool';

  let {
    load,
    t,
    lang,
    id = 'kit-pool',
    level = 2,
    extra,
  }: {
    /** Asks the route of the hub and gives its JSON; `refresh`: with `?refresh=1`. Rejects when there is no answer. */
    load: (refresh: boolean) => Promise<unknown>;
    /** Looks up `poolTexts` and the `kit.ago.*` texts in the app's dictionary. */
    t: PoolText;
    /** The language numbers are written in. */
    lang: string;
    /** The id of the heading; one panel per page needs none. */
    id?: string;
    /** The level of the heading (2: a section of a page; 3: inside a dialog that has its own title). */
    level?: 2 | 3;
    /** What an app adds to a machine (a link to its runs). */
    extra?: Snippet<[PoolMachine]>;
  } = $props();

  let answer = $state.raw<PoolAnswer | null>(null);
  let now = $state(Date.now());
  /** "Read again" is on its way. */
  let reading = $state(false);
  let said = $state('');

  const note = $derived(answer === null ? '' : poolNote(answer, t));

  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = 0;
  /** The number of the newest ask: an older one that comes back later is dropped. */
  let newest = 0;
  /** The newest ask has no answer yet. */
  let waiting = false;
  let gone = false;

  function plan(): void {
    clearTimeout(timer);
    if (gone || waiting || document.hidden) return;
    timer = setTimeout(() => void ask(false), Math.max(0, due - Date.now()));
  }

  async function ask(refresh: boolean): Promise<void> {
    clearTimeout(timer);
    newest += 1;
    const mine = newest;
    waiting = true;
    let next: PoolAnswer | null = null;
    try {
      next = poolFrom(await load(refresh));
    } catch {
      // No answer: said below, and asked again later.
    }
    if (gone || mine !== newest) return;
    waiting = false;
    // What "Read again" said goes with the next answer.
    if (!refresh) said = '';
    answer = next ?? poolUnreachable(answer);
    now = Date.now();
    due = now + answer.again * 1000;
    plan();
  }

  async function again(): Promise<void> {
    if (reading) return;
    reading = true;
    said = '';
    await ask(true);
    reading = false;
    if (answer?.status === 'ok') said = t('kit.pool.read_again');
  }

  /** The page was away: what was due meanwhile is asked now. */
  function seen(): void {
    if (document.hidden) clearTimeout(timer);
    else if (due > 0) plan();
  }

  onMount(() => {
    void ask(false);
    // The times in words grow older between two answers.
    const clock = setInterval(() => {
      if (!document.hidden) now = Date.now();
    }, 15_000);
    return () => {
      gone = true;
      clearTimeout(timer);
      clearInterval(clock);
    };
  });
</script>

<svelte:document onvisibilitychange={seen} />

<section class="kit-pool" aria-labelledby={id} data-pool data-status={answer?.status ?? 'loading'}>
  <div class="kit-pool-head">
    <svelte:element this={`h${level}`} {id} class="kit-pool-title">{t('kit.pool.title')}</svelte:element>
    <!-- Not `disabled` while it reads: the button would lose the focus. -->
    <button type="button" aria-disabled={reading} onclick={() => void again()} data-pool-refresh>{t('kit.pool.refresh')}</button>
    {#if answer === null}
      <span class="kit-pool-muted">{t('kit.pool.loading')}</span>
    {:else if answer.fetched !== null}
      <span class="kit-pool-muted" data-pool-read>{t('kit.pool.read', { ago: ago(t, now - answer.fetched) })}</span>
    {/if}
  </div>
  <!-- Always there: a live region that appears with its text is not reliably read out. -->
  <p class="kit-pool-note" role="status" data-quiet={note === '' ? '' : undefined}>{note === '' ? said : note}</p>
  {#if answer !== null && answer.machines.length > 0}
    <ul class="kit-pool-list" aria-label={t('kit.pool.list')} data-stale={answer.stale ? '' : undefined}>
      {#each answer.machines as machine (machine.id)}
        <li>
          <article
            data-machine={machine.id}
            data-state={machine.state}
            data-occupied={machine.state === 'online' && isOccupied(machine) ? '' : undefined}
          >
            <svelte:element this={`h${level + 1}`} class="kit-pool-name">{machine.label}</svelte:element>
            <p class="kit-pool-state">
              <span class="kit-pool-mark" data-color={poolColor(machine)} aria-hidden="true">{poolMark(machine)}</span>
              {poolStateWord(machine, t)}{#if machine.kind}<span class="kit-pool-muted">, {t(`kit.pool.kind.${machine.kind}`)}</span>{/if}
            </p>
            <dl>
              {#each poolRows(machine, t, lang, now) as row (row.key)}
                <div data-row={row.key}>
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              {/each}
            </dl>
            {@render extra?.(machine)}
          </article>
        </li>
      {/each}
    </ul>
  {/if}
  {#if answer?.landings !== undefined && poolLands(answer)}
    <div class="kit-pool-landings" data-pool-landings data-stale={answer.stale ? '' : undefined}>
      <svelte:element this={`h${level + 1}`} id={`${id}-landings`} class="kit-pool-name">{t('kit.pool.landings')}</svelte:element>
      {#if answer.landings.unread}
        <p class="kit-pool-unread">{t('kit.pool.landings.unread')}</p>
      {/if}
      {#if answer.landings.entries.length > 0}
        <ul aria-labelledby={`${id}-landings`}>
          {#each answer.landings.entries as landing, i (i)}
            {@const line = poolLandingLine(landing, t, now)}
            <li data-landing={landing.state}>
              <span class="kit-pool-mark" data-color={line.color} aria-hidden="true">{line.mark}</span>
              <span>{line.text}</span>
            </li>
          {/each}
        </ul>
      {/if}
      {#if answer.landings.more > 0}
        <p class="kit-pool-muted">{t('kit.pool.landings.more', { n: answer.landings.more })}</p>
      {/if}
    </div>
  {/if}
</section>

<style>
  .kit-pool {
    container-type: inline-size;
    display: grid;
    gap: 0.6rem;
  }
  .kit-pool-title,
  .kit-pool-name,
  .kit-pool-state,
  .kit-pool-note,
  dl,
  dd {
    margin: 0;
  }
  .kit-pool-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem 0.75rem;
  }
  button {
    min-block-size: 24px;
    padding: 0.2rem 0.7rem;
    background: var(--surface-2);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    cursor: pointer;
  }
  button:hover {
    border-color: var(--accent);
  }
  button[aria-disabled='true'] {
    color: var(--muted);
    cursor: progress;
  }
  @media (pointer: coarse) {
    button {
      min-block-size: 44px;
    }
  }
  .kit-pool-muted,
  dt {
    color: var(--muted);
  }
  .kit-pool-note {
    border-inline-start: 3px solid var(--warn);
    padding-inline-start: 0.5rem;
  }
  /* Nothing is wrong: the line holds at most the answer to "Read again". */
  .kit-pool-note[data-quiet] {
    border: 0;
    padding: 0;
    color: var(--muted);
  }
  .kit-pool-note:empty {
    block-size: 0;
    margin-block-start: -0.6rem;
  }
  .kit-pool-list {
    display: grid;
    gap: 0.6rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  /* As many beside each other as the panel has room for, not the window. */
  @container (min-width: 36rem) {
    .kit-pool-list {
      grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr));
    }
  }
  li {
    min-inline-size: 0;
  }
  article {
    block-size: 100%;
    padding: 0.7rem 0.85rem;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    overflow-wrap: anywhere;
  }
  /* An old list looks old; the words above say it too. */
  .kit-pool-list[data-stale] article {
    border-style: dashed;
  }
  .kit-pool-name {
    font-size: 1rem;
    color: var(--text);
    text-transform: none;
    letter-spacing: normal;
  }
  .kit-pool-state {
    margin-block-end: 0.4rem;
  }
  .kit-pool-mark {
    display: inline-block;
    inline-size: 1.1em;
    color: var(--muted);
  }
  .kit-pool-mark[data-color='ok'] {
    color: var(--ok);
  }
  .kit-pool-mark[data-color='warn'] {
    color: var(--warn);
  }
  .kit-pool-mark[data-color='bad'] {
    color: var(--bad);
  }
  .kit-pool-landings {
    display: grid;
    gap: 0.3rem;
    padding: 0.7rem 0.85rem;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    overflow-wrap: anywhere;
  }
  .kit-pool-landings[data-stale] {
    border-style: dashed;
  }
  .kit-pool-landings p {
    margin: 0;
  }
  .kit-pool-unread {
    border-inline-start: 3px solid var(--warn);
    padding-inline-start: 0.5rem;
  }
  .kit-pool-landings ul {
    display: grid;
    gap: 0.25rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .kit-pool-landings li {
    display: flex;
    gap: 0.3rem;
  }
  .kit-pool-landings .kit-pool-mark {
    flex: none;
  }
  dl {
    display: grid;
    gap: 0.15rem;
  }
  dl > div {
    display: flex;
    gap: 0.6rem;
  }
  dt {
    flex: 0 0 6.5rem;
  }
  dd {
    flex: 1 1 0;
    min-inline-size: 0;
    font-variant-numeric: tabular-nums;
  }
</style>
