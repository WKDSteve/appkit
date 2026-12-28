<script lang="ts">
  // The one button for everything that goes to another app or to an AI (`integration.svelte.ts`). It works on the
  // target that had the focus last and says which one in its hint and at the head of its menu. Without a target, or
  // when the target has no action, it is off but can still be reached, so that its hint says what is missing.
  import type { Integration } from './integration.svelte';
  import { tooltip } from './tooltip';

  let {
    integration,
    t,
    shortcut = 'Ctrl+I',
  }: {
    integration: Integration;
    /** Looks a word of the kit up in the language of the page. */
    t: (key: string) => string;
    /** The key the page binds to the command `integration`, as it is shown; empty when it binds none. */
    shortcut?: string;
  } = $props();

  const usable = $derived(integration.offers.length > 0);
  const hint = $derived(
    usable
      ? `${t('kit.integration.for')} ${integration.about}${shortcut ? ` (${shortcut})` : ''}`
      : t('kit.integration.nothing'),
  );
  let open = $state(false);
  // A press on the button of an open menu closes it (the menu does, on any press beside it); the click that follows
  // must not open it again.
  let closing = false;
  let button: HTMLButtonElement | undefined = $state();

  function press(): void {
    const wasOpen = closing;
    closing = false;
    if (wasOpen) return;
    open = integration.openMenu(button, () => (open = false));
  }
</script>

<svelte:document onfocusin={(e) => integration.follow(e.target instanceof Element ? e.target : null)} />

<button
  type="button"
  bind:this={button}
  data-integration-button
  aria-haspopup="menu"
  aria-expanded={open}
  aria-disabled={!usable}
  use:tooltip={hint}
  onpointerdown={() => (closing = open)}
  onclick={press}>{t('kit.integration.title')}</button
>

<style>
  button[aria-disabled='true'] {
    color: var(--muted);
    cursor: default;
  }
</style>
