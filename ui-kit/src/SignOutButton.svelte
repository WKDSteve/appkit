<script lang="ts">
  // The sign-out button of the bar, the same in every app: its look is the rule `.sign-out` of base.css (the colours
  // of the tokens, 24 px, 44 px for a finger). The app says what signing out does (mostly `signOut(logout, forget)`
  // of `appkit-ui/signout`); while that runs, the button stays disabled, so a second press sends no second POST.
  import { tooltip } from './tooltip';

  let {
    label,
    onsignout,
    hint = '',
  }: {
    /** The words on the button, from the app's dictionary ("Sign out"). */
    label: string;
    /**
     * Signs out; may return a promise, which the button waits for. It should not reject (`signOut` of
     * `appkit-ui/signout` never does): a rejection frees the button again and is left to the page as unhandled.
     */
    onsignout: () => unknown;
    /** What signing out does, shown by the hint popup. */
    hint?: string;
  } = $props();

  let busy = $state(false);

  async function press(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      await onsignout();
    } finally {
      busy = false;
    }
  }
</script>

<button type="button" class="sign-out" disabled={busy} aria-busy={busy} use:tooltip={hint} onclick={() => void press()}>
  {label}
</button>
