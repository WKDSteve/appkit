<script lang="ts">
  import Shell from '../../src/Shell.svelte';
  import { fill } from '../../src/i18n';
  import { shellTexts, type RailItem, type ShellState } from '../../src/shellState.svelte';
  import DocumentView from './DocumentView.svelte';
  import ListView from './ListView.svelte';

  let { shell }: { shell: ShellState } = $props();
  let area = $state('tasks');
  const areas = [
    ['tasks', 'Tasks'],
    ['plan', 'Plan'],
    ['documents', 'Documents'],
    ['learning', 'Learning'],
  ] as const;
  const rail: RailItem[] = $derived(
    areas.map(([id, label]) => ({
      id,
      label,
      icon: id === 'documents' ? sheet : box,
      href: `#view=${id}`,
      current: area === id,
      onselect: () => (area = id),
    })),
  );
</script>

{#snippet box()}
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.4">
    <rect x="3" y="3" width="12" height="12" rx="2" /><path d="m6 9 2 2 4-4" />
  </svg>
{/snippet}
{#snippet sheet()}
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.4">
    <path d="M5 2.5h5l3.5 3.5v9.5H5zM10 2.5V6h3.5" />
  </svg>
{/snippet}

<Shell
  {shell}
  t={(key, params) => fill(shellTexts.en[key], params)}
  {rail}
  railEnd={[{ id: 'options', label: 'Options', icon: box, onselect: () => {} }]}
>
  {#snippet bar()}
    <div class="bar"><strong>example</strong> <button type="button">Work</button> <button type="button">Help</button></div>
  {/snippet}
  {#snippet tabs()}
    <button type="button">List</button> <button type="button">Board</button>
  {/snippet}
  {#snippet status()}
    <div class="bar">vault: example <button type="button">hub, 12 s ago</button></div>
  {/snippet}
  {#if area === 'documents'}<DocumentView />{:else}<ListView />{/if}
</Shell>

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.25rem 0.5rem;
  }
</style>
