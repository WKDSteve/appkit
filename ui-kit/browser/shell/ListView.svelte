<script lang="ts">
  import { shellOf } from '../../src/shellState.svelte';

  let { onchoose }: { onchoose: (n: number) => void } = $props();
  const shell = shellOf();
  let chosen = $state<number | null>(null);
  $effect(() =>
    shell?.show({
      id: 'list',
      label: 'List',
      side: {
        label: 'In Tasks',
        sections: [
          { id: 'views', label: 'Saved views', count: 2, content: views },
          { id: 'tags', label: 'Tags', count: 6, open: false, content: tags },
        ],
      },
      aside: chosen === null ? undefined : { label: `Entry ${chosen}`, content: entry },
    }),
  );
  function choose(n: number): void {
    chosen = n;
    onchoose(n);
    shell?.set('aside', true);
  }
</script>

{#snippet views()}<p>Bugs this week</p><button type="button">Mine</button>{/snippet}
{#snippet tags()}<p>export</p>{/snippet}
{#snippet entry()}<p>What entry {chosen} says.</p><button type="button">Finish</button>{/snippet}

<h1>List</h1>
<ul>
  {#each { length: 60 }, n}
    <li><button type="button" data-entry={n} onclick={() => choose(n)}>Entry {n}</button></li>
  {/each}
</ul>

<style>
  h1,
  p {
    margin: 0.5rem 0.75rem;
  }
</style>
