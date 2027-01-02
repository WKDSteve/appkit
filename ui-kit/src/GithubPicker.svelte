<script lang="ts">
  // A choice of a repository on GitHub: the account that is signed in, its repositories with a search, and a field for
  // an address, which also works while nobody is signed in. What a choice does is the app's (`source.choose`); while it
  // works the picker says so and can stop it, and when a clone is there already it asks which one to take. A refusal is
  // said here and the list stays. The keys: Down from the search to the first repository, Up, Down, Home and End in the
  // list, Enter chooses, Escape closes.
  import { tick, type Snippet } from 'svelte';
  import FieldError from './FieldError.svelte';
  import GithubSignIn from './GithubSignIn.svelte';
  import {
    githubProblem,
    parseRepoAddress,
    searchRepos,
    type GithubAccount,
    type GithubPickerLabels,
    type GithubProblem,
    type GithubSource,
    type GithubStep,
  } from './github';
  import { fill } from './i18n';
  import { markHidden } from './text';

  let {
    open,
    labels,
    source,
    formatDate,
    signIn,
    onclose,
  }: {
    open: boolean;
    labels: GithubPickerLabels;
    source: GithubSource;
    /** A date the way the app writes it (ms since 1970). */
    formatDate: (at: number) => string;
    /**
     * How to sign in here, under the sentence that nobody is (a phone app: its field for a token). Without it the picker
     * offers the sign-in of the source, where it has one.
     */
    signIn?: Snippet<[retry: () => void]>;
    onclose: () => void;
  } = $props();

  const id = $props.id();
  /** The most repositories drawn at once; the search reaches the others. */
  const MAX_ROWS = 100;

  let dialog: HTMLDialogElement | undefined = $state();
  let searchBox: HTMLInputElement | undefined = $state();
  let addressBox: HTMLInputElement | undefined = $state();
  let list: HTMLElement | undefined = $state();
  let question: HTMLButtonElement | undefined = $state();

  let account = $state.raw<GithubAccount | null>(null);
  let listProblem = $state<GithubProblem | null>(null);
  let query = $state('');
  let address = $state('');
  let addressWrong = $state(false);
  /** The repository that takes the Tab key into the list (a roving tab stop). */
  let at = $state(0);

  let working = $state<string | null>(null);
  let existing = $state<{ repo: string; where: string } | null>(null);
  let problem = $state<{ problem: GithubProblem; reason: string; repo: string } | null>(null);

  // What runs now; a new question or the end of the picker ends it, and its late answer counts for nothing.
  let asking: AbortController | null = null;
  let choosing: AbortController | null = null;

  const hits = $derived(account ? searchRepos(account.repos, query) : []);
  const shown = $derived(hits.slice(0, MAX_ROWS));
  /** The sign-in of the source, while it is the way out. */
  const offered = $derived(listProblem === 'signed_out' && !signIn ? source.signIn : undefined);

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      void load();
    }
    if (!open && dialog.open) dialog.close();
  });
  $effect(() => stopAll);

  function stopAll(): void {
    asking?.abort();
    choosing?.abort();
    asking = null;
    choosing = null;
  }

  function closed(): void {
    if (dialog?.open) return;
    stopAll();
    query = '';
    address = '';
    addressWrong = false;
    at = 0;
    account = null;
    listProblem = null;
    working = null;
    existing = null;
    problem = null;
    onclose();
  }

  async function load(): Promise<void> {
    asking?.abort();
    const mine = new AbortController();
    asking = mine;
    listProblem = null;
    account = null;
    try {
      const got = await source.account(mine.signal);
      if (asking !== mine) return;
      account = got;
      await tick();
      // Whoever began to type an address in the meantime stays there.
      if (address === '' && working === null && existing === null) searchBox?.focus();
    } catch (error) {
      if (asking === mine) listProblem = githubProblem(error).problem;
    }
  }

  async function choose(repo: string, step: GithubStep): Promise<void> {
    if (working !== null) return;
    const mine = new AbortController();
    choosing = mine;
    problem = null;
    existing = null;
    working = repo;
    try {
      const outcome = await source.choose(repo, step, mine.signal);
      if (choosing !== mine) return;
      working = null;
      if (outcome.state === 'done') {
        dialog?.close();
        return;
      }
      if (outcome.state === 'existing') {
        existing = { repo, where: outcome.where };
        await tick();
        question?.focus();
        return;
      }
    } catch (error) {
      if (choosing !== mine) return;
      working = null;
      problem = { ...githubProblem(error), repo };
    }
    await backToChoice();
  }

  /** The focus goes back to where the person chose. */
  async function backToChoice(): Promise<void> {
    await tick();
    const typed = address.trim() !== '';
    const row = list?.querySelectorAll<HTMLButtonElement>('button')[at];
    (typed ? addressBox : (row ?? searchBox ?? addressBox))?.focus();
  }

  function stop(): void {
    choosing?.abort();
    choosing = null;
    working = null;
    void backToChoice();
  }

  function sendAddress(event: SubmitEvent): void {
    event.preventDefault();
    const repo = parseRepoAddress(address);
    addressWrong = repo === null;
    if (repo === null) addressBox?.focus();
    else void choose(repo, 'choose');
  }

  async function focusAt(index: number): Promise<void> {
    at = index;
    await tick();
    list?.querySelectorAll<HTMLButtonElement>('button')[at]?.focus();
  }

  function searchKey(event: KeyboardEvent): void {
    if (event.key !== 'ArrowDown' || shown.length === 0) return;
    event.preventDefault();
    void focusAt(0);
  }

  function listKey(event: KeyboardEvent, index: number): void {
    const last = shown.length - 1;
    const to = { ArrowDown: Math.min(index + 1, last), ArrowUp: index - 1, Home: 0, End: last }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    // Up from the first one goes back to the search.
    if (to < 0) searchBox?.focus();
    else void focusAt(to);
  }

  function countText(all: GithubAccount): string {
    if (all.repos.length === 0) return labels.empty;
    if (shown.length === 0) return labels.none;
    if (hits.length > shown.length) return fill(labels.more, { n: shown.length, all: hits.length });
    return fill(labels.count, { n: shown.length });
  }

  function problemText(p: NonNullable<typeof problem>): string {
    return fill(labels.problems[p.problem], { repo: p.repo, name: p.repo.split('/')[1] ?? '', reason: markHidden(p.reason) });
  }
</script>

<dialog bind:this={dialog} class="github" aria-labelledby="{id}-title" onclose={closed}>
  {#if open}
    <header>
      <h2 id="{id}-title">{labels.title}</h2>
      <button type="button" class="close" aria-label={labels.close} onclick={() => dialog?.close()}>×</button>
    </header>

    <div role="status" class="live">
      {#if working !== null}<p class="working">{fill(labels.working, { repo: working })}</p>{/if}
    </div>

    {#if problem}
      <p class="problem" role="alert" data-problem={problem.problem}>{problemText(problem)}</p>
    {/if}

    {#if working !== null}
      <div class="row"><button type="button" onclick={stop}>{labels.stop}</button></div>
    {:else if existing}
      {@const found = existing}
      <p id="{id}-existing">{fill(labels.existing, { repo: found.repo, where: markHidden(found.where) })}</p>
      <div class="row" role="group" aria-labelledby="{id}-existing">
        <button bind:this={question} type="button" class="primary" onclick={() => void choose(found.repo, 'existing')}>{labels.useExisting}</button>
        <button type="button" onclick={() => void choose(found.repo, 'clone')}>{labels.cloneAnew}</button>
        <button
          type="button"
          onclick={() => {
            existing = null;
            void backToChoice();
          }}>{labels.back}</button
        >
      </div>
    {:else}
      {#if account}
        {@const all = account}
        <p class="account">{fill(labels.account, { login: all.login })}</p>
        <label class="field">
          <span>{labels.search}</span>
          <input
            bind:this={searchBox}
            bind:value={query}
            type="search"
            spellcheck="false"
            autocomplete="off"
            autocapitalize="none"
            maxlength="100"
            onkeydown={searchKey}
            oninput={() => (at = 0)}
          />
        </label>
        <p class="note" role="status">{countText(all)}{all.more ? ` ${labels.listEnds}` : ''}</p>
        {#if shown.length > 0}
          <ul class="repos" aria-label={labels.list} bind:this={list}>
            {#each shown as repo, i (repo.name)}
              <li>
                <button
                  type="button"
                  tabindex={i === at ? 0 : -1}
                  onclick={() => void choose(repo.name, 'choose')}
                  onkeydown={(e) => listKey(e, i)}
                  onfocus={() => (at = i)}
                >
                  <span class="name" translate="no">{repo.name}</span>
                  {#if repo.private}<span class="tag">{labels.private}</span>{/if}
                  {#if repo.changedAt !== null}
                    <span class="note when">{fill(labels.changed, { date: formatDate(repo.changedAt) })}</span>
                  {/if}
                  {#if repo.description}<span class="note about">{markHidden(repo.description)}</span>{/if}
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      {:else if listProblem}
        <div class="problem" role="alert" data-problem={listProblem}>
          <p>{offered ? labels.signedOut : fill(labels.problems[listProblem], { repo: '', name: '', reason: '' })}</p>
          {#if !offered && !(signIn && listProblem === 'signed_out')}
            <button type="button" onclick={() => void load()}>{labels.retry}</button>
          {/if}
        </div>
        {#if signIn && listProblem === 'signed_out'}{@render signIn(() => void load())}{/if}
        {#if offered}<GithubSignIn {labels} signIn={offered} ondone={() => void load()} />{/if}
      {:else}
        <p class="note" role="status">{labels.loading}</p>
      {/if}

      <form class="address" novalidate onsubmit={sendAddress}>
        <label for="{id}-address">{labels.address}</label>
        <div class="row">
          <input
            id="{id}-address"
            bind:this={addressBox}
            bind:value={address}
            type="url"
            inputmode="url"
            enterkeyhint="go"
            placeholder="https://github.com/…/…"
            autocomplete="off"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
            maxlength="300"
            aria-invalid={addressWrong || undefined}
            aria-describedby={addressWrong ? `${id}-hint ${id}-wrong` : `${id}-hint`}
            oninput={() => (addressWrong = false)}
          />
          <button type="submit" class={{ primary: address.trim() !== '' }}>{labels.open}</button>
        </div>
        <p id="{id}-hint" class="note">{labels.addressHint}</p>
        <FieldError id="{id}-wrong" text={addressWrong ? labels.addressWrong : null} />
      </form>
    {/if}
  {/if}
</dialog>

<style>
  dialog {
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    padding: 0.75rem 1rem 1rem;
    inline-size: min(36rem, calc(100vw - 2rem));
    max-block-size: min(42rem, calc(100vh - 2rem));
    max-block-size: min(42rem, calc(100dvh - 2rem));
    box-sizing: border-box;
  }
  dialog[open] {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  dialog::backdrop {
    background: var(--backdrop);
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  h2,
  p {
    margin: 0;
  }
  h2 {
    font-size: 1.1rem;
  }
  .live:empty {
    display: none;
  }
  .note {
    font-size: 0.85rem;
    color: var(--muted);
  }
  .field,
  .address {
    display: grid;
    gap: 0.25rem;
  }
  .address {
    border-block-start: 1px solid var(--line);
    padding-block-start: 0.6rem;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  .address input {
    flex: 1 1 14rem;
    min-inline-size: 0;
  }
  input {
    box-sizing: border-box;
    inline-size: 100%;
    background: var(--surface-2);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 0.35rem 0.5rem;
    font: inherit;
    /* Not below 16 px: iOS Safari zooms into the page when a smaller field takes the focus. */
    font-size: max(1rem, var(--font-size));
  }
  input[aria-invalid] {
    border-color: var(--bad);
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
  .close {
    background: none;
    border: 0;
    color: var(--muted);
    font-size: 1.4rem;
    line-height: 1;
    min-inline-size: 24px;
    padding: 0;
  }
  .problem {
    border: 1px solid var(--warn);
    border-radius: var(--radius);
    padding: 0.5rem;
    display: grid;
    gap: 0.4rem;
    justify-items: start;
    overflow-wrap: anywhere;
  }
  .repos {
    list-style: none;
    margin: 0;
    padding: 0;
    overflow-y: auto;
    /* Three rows stay in sight in a low window; the dialog itself scrolls then. */
    min-block-size: 9rem;
    border: 1px solid var(--line);
    border-radius: var(--radius);
  }
  .repos li + li {
    border-block-start: 1px solid var(--line);
  }
  .repos button {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    gap: 0.1rem 0.5rem;
    align-items: baseline;
    inline-size: 100%;
    border: 0;
    border-radius: 0;
    background: none;
    padding: 0.45rem 0.6rem;
    text-align: start;
  }
  .repos button:hover {
    background: var(--accent-soft);
  }
  .repos button:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .name {
    grid-column: 1;
    overflow-wrap: anywhere;
  }
  .tag {
    grid-column: 2;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 0 0.35rem;
    font-size: 0.75rem;
    color: var(--muted);
  }
  .when {
    grid-column: 3;
    white-space: nowrap;
  }
  .about {
    grid-column: 1 / -1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  @media (width < 30rem) {
    dialog {
      padding: 0.6rem 0.75rem 0.75rem;
    }
    .repos button {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .when {
      grid-column: 1 / -1;
      grid-row: 3;
    }
  }
  @media (pointer: coarse) {
    button,
    input {
      min-block-size: 44px;
    }
    .close {
      min-inline-size: 44px;
    }
  }
</style>
