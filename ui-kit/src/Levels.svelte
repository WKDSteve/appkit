<script lang="ts">
  // One level of a narrow page at a time (`LevelStack`): the first, or over it the one that was opened, with a head that
  // has the way back and the title. The levels below stay as they are, not drawn, so that coming back finds the list
  // where it was: scrolled to the same place, the focus on the entry that was opened.
  import { tick, type Snippet } from 'svelte';
  import type { Level, LevelStack } from './levelStack.svelte';
  import type { ShellKey } from './shell-words';
  import { tooltip } from './tooltip';

  let {
    stack,
    title,
    t,
    first,
    level,
    end,
  }: {
    stack: LevelStack;
    /** The title of the first level: the way back from the second says it. */
    title: string;
    t: (key: ShellKey, params?: Record<string, string>) => string;
    first: Snippet;
    /** Draws a level above the first, by its `kind`. */
    level: Snippet<[Level]>;
    /** At the far end of the head of a level (how old the data is, what waits). */
    end?: Snippet;
  } = $props();

  $effect(() => stack.start());

  const all = $derived(stack.levels);
  const depth = $derived(all.length);
  let box: HTMLDivElement | undefined = $state();
  /** What had the focus in each level when the next one opened, and how far it was scrolled. */
  const left: { focus: Element | null; scroll: number }[] = [];
  const pane = (at: number): HTMLElement | null => box?.querySelector<HTMLElement>(`:scope > [data-level="${at}"]`) ?? null;

  let was: number | undefined;
  // Before the page changes: a level that is not drawn any more has lost its focus and its place.
  $effect.pre(() => {
    const now = depth;
    const before = was;
    was = now;
    if (before === undefined || before === now) return;
    if (now > before) {
      left.length = before;
      left[before] = { focus: document.activeElement, scroll: pane(before)?.scrollTop ?? 0 };
    }
    const kept = now < before ? left[now] : undefined;
    void tick().then(() => {
      if (now !== was) return;
      const to = pane(now);
      if (!to) return;
      if (now > before) {
        to.querySelector<HTMLElement>('.kit-level-title')?.focus();
        return;
      }
      to.scrollTop = kept?.scroll ?? 0;
      const back = kept?.focus;
      if (back instanceof HTMLElement && to.contains(back)) back.focus({ preventScroll: true });
      else to.focus({ preventScroll: true });
    });
  });
</script>

<div class="kit-levels" bind:this={box}>
  <div class="kit-level" data-level="0" tabindex="-1" hidden={depth > 0}>{@render first()}</div>
  {#each all as one, i (`${i} ${one.kind} ${one.id}`)}
    {@const below = i === 0 ? title : (all[i - 1]?.title ?? title)}
    <div class="kit-level" data-level={i + 1} tabindex="-1" hidden={i + 1 < depth}>
      <div class="kit-level-head">
        <button
          type="button"
          data-level-back
          aria-label={t('kit.levels.back', { name: below })}
          use:tooltip={t('kit.levels.back', { name: below })}
          onclick={() => stack.back()}
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <path d="m12.5 4-6 6 6 6" />
          </svg>
        </button>
        <h1 class="kit-level-title" tabindex="-1">{one.title}</h1>
        {@render end?.()}
      </div>
      {@render level(one)}
    </div>
  {/each}
</div>

<style>
  .kit-levels {
    block-size: 100%;
    min-block-size: 0;
  }
  .kit-level {
    block-size: 100%;
    overflow: auto;
  }
  .kit-level[hidden] {
    display: none;
  }
  .kit-level:focus-visible {
    outline-offset: -2px;
  }
  .kit-level-head {
    position: sticky;
    inset-block-start: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.25rem 0.5rem 0.25rem 0.25rem;
    background: var(--surface);
    border-block-end: 1px solid var(--line);
  }
  .kit-level-title {
    flex: 1;
    min-inline-size: 0;
    margin: 0;
    font-size: 1.05rem;
    overflow-wrap: anywhere;
  }
  .kit-level-title:focus-visible {
    outline-offset: 2px;
  }
  button {
    display: grid;
    flex: none;
    place-items: center;
    min-inline-size: 48px;
    min-block-size: 48px;
    padding: 0;
    background: none;
    color: var(--text);
    border: 0;
    border-radius: var(--radius);
    cursor: pointer;
  }
  button:hover {
    background: var(--surface-2);
  }
</style>
