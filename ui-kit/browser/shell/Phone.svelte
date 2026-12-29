<script lang="ts">
  // The page of a phone: the levels over the bar at the lower edge, without the shell. `?phone` opens it.
  import BottomBar from '../../src/BottomBar.svelte';
  import { fill } from '../../src/i18n';
  import Levels from '../../src/Levels.svelte';
  import { LevelStack, type Level } from '../../src/levelStack.svelte';
  import { shellTexts, type RailItem, type ShellKey } from '../../src/shellState.svelte';

  const t = (key: ShellKey, params?: Record<string, string>) => fill(shellTexts.en[key], params);
  const entry = (id: string): Level => ({ kind: 'entry', id, title: `Entry ${id}` });
  const note = (id: string): Level => ({ kind: 'note', id, title: `Note ${id}` });
  const stack = new LevelStack({
    toRoute: (levels) => Object.fromEntries(levels.map((l) => [l.kind, l.id])),
    fromRoute: (route) => [
      ...(route['entry'] ? [entry(route['entry'])] : []),
      ...(route['note'] ? [note(route['note'])] : []),
    ],
  });
  let area = $state('today');
  const items: RailItem[] = $derived(
    ['Today', 'List', 'New', 'Decide', 'Lists', 'Device'].map((label) => ({
      id: label.toLowerCase(),
      label,
      icon: dot,
      current: area === label.toLowerCase(),
      onselect: () => (area = label.toLowerCase()),
    })),
  );
</script>

{#snippet dot()}<svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor"><circle cx="10" cy="10" r="5" /></svg>{/snippet}

<div class="phone">
  <main>
    <Levels {stack} title="Today" {t}>
      {#snippet first()}
        <h1>Today</h1>
        <ul>
          {#each { length: 60 }, n}
            <li><button type="button" data-entry={n} onclick={() => stack.open(entry(String(n)))}>Entry {n}</button></li>
          {/each}
        </ul>
      {/snippet}
      {#snippet level(one)}
        <p>What {one.title} says.</p>
        {#if one.kind === 'entry'}<button type="button" id="note" onclick={() => stack.open(note('1'))}>Its note</button>{/if}
      {/snippet}
    </Levels>
  </main>
  <nav aria-label="Areas"><BottomBar {items} {t} /></nav>
</div>

<style>
  .phone {
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    block-size: 100dvh;
  }
  main {
    min-block-size: 0;
  }
  h1,
  p {
    margin: 0.75rem;
  }
</style>
