<script lang="ts">
  // The options of the view that is shown (grouping, order, density, columns), at their button: they open where the
  // person pressed, stay inside the window, and the view beside them changes at once.
  import type { Snippet } from 'svelte';
  import Pop from './Pop.svelte';

  let {
    label,
    hint = '',
    name = 'view-options',
    children,
  }: { label: string; hint?: string; name?: string; children: Snippet<[() => void]> } = $props();
</script>

<Pop {label} {hint} {name} kind="kit-view-options" {children}>
  {#snippet button()}
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
      <path d="M2 5h6m4 0h2M2 11h2m4 0h6" /><circle cx="10" cy="5" r="2" /><circle cx="6" cy="11" r="2" />
    </svg>
    {label}
  {/snippet}
</Pop>

<style>
  :global(.kit-view-options) {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-block-size: 28px;
    padding: 0.15rem 0.7rem;
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    white-space: nowrap;
    cursor: pointer;
  }
  :global(.kit-view-options:hover) {
    background: var(--surface-2);
  }
  @media (pointer: coarse) {
    :global(.kit-view-options) {
      min-block-size: 44px;
    }
  }
</style>
