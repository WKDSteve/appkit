<script lang="ts">
  // Signing in to GitHub through the hub: a button; then the one-time code `gh` got, to copy, beside the link to the page
  // of GitHub that asks for it. The address is the text of this page, never one that came with the code. The login stays
  // with `gh`. Going away, or Stop, ends the wait.
  import { tick } from 'svelte';
  import { DEVICE_URL, githubProblem, type GithubPickerLabels, type GithubProblem, type GithubSource } from './github';

  let {
    labels,
    signIn,
    ondone,
  }: {
    labels: GithubPickerLabels;
    signIn: NonNullable<GithubSource['signIn']>;
    ondone: () => void;
  } = $props();

  const id = $props.id();
  let asking = $state(false);
  let code = $state<string | null>(null);
  let copied = $state(false);
  let problem = $state<GithubProblem | null>(null);
  let startButton: HTMLButtonElement | undefined = $state();
  let copyButton: HTMLButtonElement | undefined = $state();

  let running: AbortController | null = null;
  $effect(() => () => running?.abort());

  async function start(): Promise<void> {
    if (running) return;
    const mine = new AbortController();
    running = mine;
    asking = true;
    copied = false;
    problem = null;
    try {
      const begun = await signIn(mine.signal);
      if (running !== mine) return;
      code = begun.code;
      await tick();
      copyButton?.focus();
      await begun.done;
      if (running !== mine) return;
      running = null;
      ondone();
    } catch (error) {
      if (running === mine) await end(githubProblem(error).problem);
    }
  }

  async function end(why: GithubProblem | null): Promise<void> {
    running?.abort();
    running = null;
    asking = false;
    code = null;
    problem = why;
    await tick();
    startButton?.focus();
  }

  async function copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      // Refused: the code stands there to be typed.
    }
  }
</script>

<div class="sign-in">
  {#if problem}<p role="alert" data-problem={problem}>{labels.problems[problem]}</p>{/if}
  {#if code !== null}
    {@const shown = code}
    <p id="{id}-code">{labels.code}</p>
    <div class="row">
      <strong class="code" translate="no" aria-labelledby="{id}-code" role="group">{shown}</strong>
      <button bind:this={copyButton} type="button" onclick={() => void copy(shown)}>{copied ? labels.copied : labels.copy}</button>
      <a href={DEVICE_URL} target="_blank" rel="noopener noreferrer">{labels.devicePage}</a>
    </div>
    <p class="note">{labels.codeHint}</p>
  {/if}
  <p class="note" role="status">{code !== null ? labels.codeWaiting : asking ? labels.loading : ''}</p>
  {#if asking}
    <button type="button" onclick={() => void end(null)}>{labels.stop}</button>
  {:else}
    <button bind:this={startButton} type="button" class="primary" onclick={() => void start()}>{labels.signIn}</button>
  {/if}
</div>

<style>
  .sign-in {
    display: grid;
    gap: 0.5rem;
    justify-items: start;
  }
  p {
    margin: 0;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    align-items: center;
  }
  .code {
    font-family: var(--mono);
    font-size: 1.5rem;
    letter-spacing: 0.08em;
    -webkit-user-select: all;
    user-select: all;
  }
  .note {
    font-size: 0.85rem;
    color: var(--muted);
  }
  .note:empty {
    display: none;
  }
  button {
    min-block-size: 24px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    color: inherit;
    font: inherit;
    padding: 0.25rem 0.75rem;
    cursor: pointer;
  }
  button.primary {
    background: var(--accent);
    color: var(--accent-text);
    border-color: var(--accent);
  }
  @media (pointer: coarse) {
    button {
      min-block-size: 44px;
    }
  }
</style>
