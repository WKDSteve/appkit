<script lang="ts">
  // The field for a token of GitHub, for an app that asks GitHub itself (a phone app, a page without a hub): the link to
  // GitHub's page that makes one, the field, and the words of the app on where the token stays. It keeps nothing: the
  // app gets the token, and what was typed goes with the form.
  import type { GithubTokenLabels } from './github';
  import { REVOKE_URL } from './repo';
  import { tooltip } from './tooltip';

  let {
    labels,
    templateUrl,
    revokeUrl = REVOKE_URL,
    busy = false,
    onsave,
  }: {
    labels: GithubTokenLabels;
    /** GitHub's prefilled page for a token of this app (`tokenTemplateUrl` of appkit-web/github). */
    templateUrl: string;
    /** Where a token is revoked. */
    revokeUrl?: string;
    busy?: boolean;
    onsave: (token: string) => void;
  } = $props();

  const id = $props.id();
  let draft = $state('');
  let reveal = $state(false);

  function save(event: SubmitEvent): void {
    event.preventDefault();
    const token = draft.trim();
    if (token !== '' && !busy) onsave(token);
  }
</script>

<form onsubmit={save}>
  <p>
    <a href={templateUrl} target="_blank" rel="noopener noreferrer" use:tooltip={labels.signInHint}>{labels.signIn}</a>
  </p>
  <label for="{id}-token">{labels.token}</label>
  <div class="row">
    <input
      id="{id}-token"
      type={reveal ? 'text' : 'password'}
      bind:value={draft}
      autocomplete="off"
      autocapitalize="none"
      autocorrect="off"
      spellcheck="false"
      enterkeyhint="done"
      aria-describedby="{id}-where"
      required
    />
    <button type="button" aria-pressed={reveal} onclick={() => (reveal = !reveal)}>{labels.showToken}</button>
  </div>
  <p id="{id}-where" class="note">
    {labels.tokenWhere}
    <a href={revokeUrl} target="_blank" rel="noopener noreferrer">{labels.revoke}</a>
  </p>
  <button type="submit" class="primary" disabled={busy || draft.trim() === ''}>{labels.saveToken}</button>
</form>

<style>
  form {
    display: grid;
    gap: 0.4rem;
  }
  p {
    margin: 0;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }
  .note {
    color: var(--muted);
  }
  input {
    flex: 1 1 12rem;
    min-inline-size: 0;
    min-block-size: 24px;
    /* Not below 16 px: iOS Safari zooms into the page when a smaller field takes the focus. */
    font-size: max(1rem, var(--font-size));
  }
  button {
    min-block-size: 24px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    color: inherit;
    font: inherit;
    padding: 0.2rem 0.7rem;
    cursor: pointer;
  }
  button.primary {
    background: var(--accent);
    color: var(--accent-text);
    border-color: var(--accent);
  }
  button:disabled {
    opacity: 0.6;
    cursor: default;
  }
  @media (pointer: coarse) {
    button,
    input {
      min-block-size: 44px;
    }
  }
</style>
