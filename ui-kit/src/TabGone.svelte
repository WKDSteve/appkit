<script lang="ts">
  // In the place of a pinned thing that is not there any more: says so and offers to close its tab.
  import type { ShellKey } from './shell-words';

  let {
    label,
    t,
    onclose,
  }: { label: string; t: (key: ShellKey, params?: Record<string, string>) => string; onclose: () => void } = $props();
</script>

<div class="kit-tab-gone">
  <p>{t('kit.tabs.gone_text', { name: label })}</p>
  <button type="button" onclick={onclose}>{t('kit.tabs.gone_close')}</button>
</div>

<style>
  .kit-tab-gone {
    display: grid;
    justify-items: center;
    gap: 0.75rem;
    padding: 2rem 1rem;
    text-align: center;
  }
  p {
    margin: 0;
    overflow-wrap: anywhere;
  }
  button {
    min-block-size: 28px;
    padding: 0.3rem 0.8rem;
    background: var(--surface-2);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    cursor: pointer;
  }
  @media (pointer: coarse) {
    button {
      min-block-size: 44px;
    }
  }
</style>
