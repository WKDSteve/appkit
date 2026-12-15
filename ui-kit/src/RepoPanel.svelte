<script lang="ts">
  // The storage tab of a phone app that keeps a folder or a repository itself (appkit-web/working-copy, through
  // appkit-web/github): where the copy comes from and how old it is, what the phone changed, the commit message, Commit
  // and push, Get from GitHub, the conflicts with a choice for each file, the token and when it runs out, and
  // Disconnect and delete behind a native dialog. Before anything is loaded it is the setup: pick a folder, or sign in
  // to GitHub (GitHub's page for a token of this app, since GitHub's sign-in sends no CORS), paste the token, choose a
  // repository. The panel holds no data of its own: the app hands in the state of its copy and the actions, and
  // updates the state when an action resolved. What went wrong is one state with its next step (`repoProblem`).
  import { fill } from './i18n';
  import {
    problemStep,
    repoProblem,
    REVOKE_URL,
    TOKEN_SOON_DAYS,
    tokenDaysLeft,
    type RepoActions,
    type RepoChange,
    type RepoChoice,
    type RepoInfo,
    type RepoPanelLabels,
    type RepoProblem,
    type RepoToken,
  } from './repo';
  import { tooltip } from './tooltip';

  let {
    labels,
    info,
    changes = [],
    token = null,
    message = '',
    canSend = true,
    templateUrl,
    revokeUrl = REVOKE_URL,
    actions,
    formatTime = (ms: number) => new Date(ms).toLocaleString(),
    formatDate = (ms: number) => new Date(ms).toLocaleDateString(),
    now = () => Date.now(),
  }: {
    labels: RepoPanelLabels;
    /** The state of the copy; `null` before anything is loaded (the panel is then the setup). */
    info: RepoInfo | null;
    /** What the phone changed (`status()`). */
    changes?: readonly RepoChange[];
    /** The kept token, `null` without one. */
    token?: RepoToken | null;
    /** The commit message the app proposes from what was done ("tasks(mobile): new ..."); the person may change it. */
    message?: string;
    /** Without it there is no commit and no push (an app that only reads, like testing mobile). */
    canSend?: boolean;
    /** GitHub's prefilled page for a token of this app (`tokenTemplateUrl` of appkit-web/github). */
    templateUrl: string;
    /** Where a token is revoked. */
    revokeUrl?: string;
    actions: RepoActions;
    formatTime?: (ms: number) => string;
    formatDate?: (ms: number) => string;
    now?: () => number;
  } = $props();

  const id = $props.id();

  let busy = $state(false);
  let problem = $state<RepoProblem | null>(null);
  let done = $state('');
  // The last action, for Try again. Not state: nothing on the page reads it.
  let last: (() => Promise<string | void>) | null = null;

  let tokenOpen = $state(false);
  let draft = $state('');
  let reveal = $state(false);
  let repos = $state<readonly RepoChoice[] | null>(null);
  let chosen = $state('');
  let branch = $state('');
  let edited = $state<string | null>(null);
  const commitText = $derived(edited ?? message);
  const chosenRepo = $derived(repos?.find((r) => r.fullName === chosen) ?? null);

  let dialog: HTMLDialogElement | undefined = $state();
  let confirmed = false;

  const conflicts = $derived(info?.conflicts ?? []);
  const canCommit = $derived(!busy && conflicts.length === 0 && changes.length > 0 && commitText.trim() !== '');

  async function run(action: () => Promise<string | void>): Promise<void> {
    if (busy) return;
    last = action;
    busy = true;
    problem = null;
    done = '';
    try {
      const result = await action();
      if (typeof result === 'string') done = result;
    } catch (error) {
      problem = repoProblem(error);
    } finally {
      busy = false;
    }
  }

  function step(kind: ReturnType<typeof problemStep>): void {
    if (kind === 'retry' && last) void run(last);
    else if (kind === 'renew') {
      problem = null;
      tokenOpen = true;
    } else if (kind === 'pull') void run(pull);
  }

  function showRepos(list: readonly RepoChoice[]): void {
    repos = list;
    const first = list[0];
    chosen = first?.fullName ?? '';
    branch = first?.defaultBranch ?? '';
  }

  async function listRepos(): Promise<void> {
    showRepos(await actions.repos());
  }

  function fromGithub(): void {
    if (token) void run(listRepos);
    else tokenOpen = true;
  }

  function saveToken(event: SubmitEvent): void {
    event.preventDefault();
    const value = draft.trim();
    if (value === '') return;
    void run(async () => {
      await actions.saveToken(value);
      draft = '';
      reveal = false;
      tokenOpen = false;
      if (!info) await listRepos();
    });
  }

  function load(event: SubmitEvent): void {
    event.preventDefault();
    const repo = chosen;
    const ref = branch.trim();
    if (!repo || ref === '') return;
    void run(async () => {
      await actions.load(repo, ref);
      repos = null;
    });
  }

  async function pull(): Promise<string> {
    const result = await actions.pull();
    if (result.conflicts.length > 0) return '';
    return result.taken.length > 0 ? fill(labels.pulled, { n: result.taken.length }) : labels.upToDate;
  }

  function send(): void {
    const text = commitText.trim();
    void run(async () => {
      const sha = await actions.commit(text);
      edited = null;
      return fill(labels.sent, { sha: sha.slice(0, 7) });
    });
  }

  function askForget(): void {
    confirmed = false;
    dialog?.showModal();
  }

  function confirmForget(): void {
    confirmed = true;
    dialog?.close();
  }

  // The dialog's state follows its close event: Cancel, Escape and the back gesture all end here, unconfirmed.
  function closed(): void {
    if (!confirmed) return;
    confirmed = false;
    void run(async () => {
      await actions.forget();
      tokenOpen = false;
      repos = null;
      edited = null;
    });
  }

  function problemText(p: RepoProblem): string {
    switch (p.kind) {
      case 'offline':
        return labels.offline;
      case 'rate-limited':
        return p.resetAt === null ? labels.rateLimitedLater : fill(labels.rateLimited, { time: formatTime(p.resetAt) });
      case 'token-expired':
        return labels.tokenExpired;
      case 'token-forbidden':
        return labels.tokenForbidden;
      case 'head-moved':
        return labels.headMoved;
      case 'conflicts':
        return labels.mustSettle;
      case 'full':
        return labels.full;
      case 'not-found':
        return labels.notFound;
      case 'failed':
        return fill(labels.failed, { message: p.message });
    }
  }

  function stepLabel(kind: ReturnType<typeof problemStep>): string {
    return kind === 'retry' ? labels.retry : kind === 'renew' ? labels.renew : kind === 'pull' ? labels.pull : '';
  }

  function tokenText(t: RepoToken): string {
    const days = tokenDaysLeft(t, now());
    const who = fill(labels.tokenOf, { login: t.login });
    if (days === null || t.expiresAt === null) return `${who} ${labels.tokenNoEnd}`;
    const date = formatDate(t.expiresAt);
    if (days < 0) return `${who} ${fill(labels.tokenEnded, { date })}`;
    if (days <= TOKEN_SOON_DAYS) return `${who} ${fill(labels.tokenEndsSoon, { n: days, date })}`;
    return `${who} ${fill(labels.tokenEnds, { date })}`;
  }

  const kindLabel = (kind: RepoChange['kind']): string => labels[kind];
  const tokenSoon = $derived.by(() => {
    if (!token) return false;
    const days = tokenDaysLeft(token, now());
    return days !== null && days <= TOKEN_SOON_DAYS;
  });
</script>

{#snippet tokenEntry()}
  <form class="repo-token" onsubmit={saveToken}>
    <p>
      <a href={templateUrl} target="_blank" rel="noopener noreferrer" use:tooltip={labels.signInHint}>{labels.signIn}</a>
    </p>
    <label for="{id}-token">{labels.token}</label>
    <div class="repo-row">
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
    <p id="{id}-where" class="repo-note">
      {labels.tokenWhere}
      <a href={revokeUrl} target="_blank" rel="noopener noreferrer">{labels.revoke}</a>
    </p>
    <button type="submit" class="primary" disabled={busy || draft.trim() === ''}>{labels.saveToken}</button>
  </form>
{/snippet}

<section class="repo" aria-labelledby="{id}-title" aria-busy={busy}>
  <h2 id="{id}-title">{labels.title}</h2>

  {#if info}
    <p class="repo-source">
      {info.source.kind === 'github'
        ? fill(labels.sourceGithub, { repo: info.source.repo, branch: info.source.branch })
        : fill(labels.sourceFolder, { name: info.source.name })}
      {#if info.readAt !== null}
        <span class="repo-note">{fill(labels.readAt, { time: formatTime(info.readAt) })}</span>
      {/if}
    </p>
  {:else}
    <p>{labels.setupIntro}</p>
  {/if}

  <p class="repo-status" role="status">{busy ? labels.busy : done}</p>

  {#if problem}
    {@const next = problemStep(problem)}
    <div class="repo-problem" role="alert" data-problem={problem.kind}>
      <p>{problemText(problem)}</p>
      {#if next}
        <button type="button" disabled={busy} onclick={() => step(next)}>{stepLabel(next)}</button>
      {/if}
    </div>
  {/if}

  {#if !info}
    <div class="repo-row">
      {#if actions.pickFolder}
        <button type="button" disabled={busy} onclick={() => actions.pickFolder && void run(actions.pickFolder)}>
          {labels.pickFolder}
        </button>
      {/if}
      <button type="button" disabled={busy} onclick={fromGithub}>{labels.fromGithub}</button>
    </div>
    {#if tokenOpen}
      {@render tokenEntry()}
    {:else if repos}
      {#if repos.length === 0}
        <p class="repo-note">{labels.noRepos}</p>
      {:else}
        <form class="repo-load" onsubmit={load}>
          <label for="{id}-repo">{labels.repo}</label>
          <select id="{id}-repo" bind:value={chosen} onchange={() => (branch = chosenRepo?.defaultBranch ?? '')}>
            {#each repos as r (r.fullName)}
              <option value={r.fullName}>{r.fullName}</option>
            {/each}
          </select>
          <label for="{id}-branch">{labels.branch}</label>
          <input
            id="{id}-branch"
            bind:value={branch}
            autocomplete="off"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
            required
          />
          {#if chosenRepo && !chosenRepo.canPush && canSend}
            <p class="repo-note">{labels.readOnly}</p>
          {/if}
          <button type="submit" class="primary" disabled={busy || !chosen || branch.trim() === ''}>{labels.load}</button>
        </form>
      {/if}
    {/if}
  {:else if info.source.kind === 'github'}
    {#if conflicts.length > 0}
      <h3>{labels.conflicts}</h3>
      <p>{labels.conflictsIntro}</p>
      <ul class="repo-conflicts">
        {#each conflicts as path (path)}
          <li role="group" aria-label={path}>
            <span class="repo-path">{path}</span>
            <span class="repo-row">
              <button type="button" disabled={busy} onclick={() => void run(() => actions.resolve(path, 'mine'))}>
                {labels.keepMine}
              </button>
              <button type="button" disabled={busy} onclick={() => void run(() => actions.resolve(path, 'theirs'))}>
                {labels.keepTheirs}
              </button>
            </span>
          </li>
        {/each}
      </ul>
    {/if}

    <h3>{labels.changes}</h3>
    {#if changes.length === 0}
      <p class="repo-note">{labels.noChanges}</p>
    {:else}
      <ul class="repo-changes">
        {#each changes as change (change.path)}
          <li><span class="repo-path">{change.path}</span> <span class="repo-kind">{kindLabel(change.kind)}</span></li>
        {/each}
      </ul>
    {/if}

    {#if canSend}
      <label for="{id}-message">{labels.message}</label>
      <textarea id="{id}-message" rows="2" value={commitText} oninput={(e) => (edited = e.currentTarget.value)}></textarea>
      {#if conflicts.length > 0}
        <p class="repo-note">{labels.mustSettle}</p>
      {/if}
    {/if}
    <div class="repo-row">
      {#if canSend}
        <button type="button" class="primary" disabled={!canCommit} onclick={send}>{labels.send}</button>
      {/if}
      <button type="button" disabled={busy} onclick={() => void run(pull)}>{labels.pull}</button>
    </div>

    {#if token}
      <p class="repo-token-state" class:repo-soon={tokenSoon}>
        {tokenText(token)}
        <button type="button" disabled={busy} onclick={() => (tokenOpen = !tokenOpen)}>{labels.renew}</button>
      </p>
    {/if}
    {#if tokenOpen}
      {@render tokenEntry()}
    {/if}
  {:else if actions.exportFolder}
    <div class="repo-row">
      <button
        type="button"
        disabled={busy}
        onclick={() =>
          void run(async () => {
            await actions.exportFolder?.();
            return labels.exported;
          })}>{labels.exportFolder}</button
      >
    </div>
  {/if}

  {#if info}
    <button type="button" class="repo-forget" disabled={busy} onclick={askForget}>{labels.forget}</button>
  {/if}
</section>

<dialog bind:this={dialog} class="repo-dialog" closedby="closerequest" aria-labelledby="{id}-forget" onclose={closed}>
  <h2 id="{id}-forget">{labels.forgetTitle}</h2>
  <p>{info?.source.kind === 'folder' ? labels.forgetBodyFolder : labels.forgetBody}</p>
  {#if changes.length > 0}
    <p>{fill(labels.forgetUnsent, { n: changes.length })}</p>
  {/if}
  <div class="repo-row">
    <button type="button" onclick={() => dialog?.close()}>{labels.cancel}</button>
    <button type="button" class="danger" onclick={confirmForget}>{labels.forgetConfirm}</button>
  </div>
</dialog>

<style>
  .repo {
    display: grid;
    gap: 0.5rem;
  }
  .repo h2,
  .repo h3,
  .repo p {
    margin: 0;
  }
  .repo-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }
  .repo-note,
  .repo-kind {
    color: var(--muted);
  }
  .repo-problem {
    border: 1px solid var(--warn);
    border-radius: var(--radius);
    padding: 0.5rem;
    display: grid;
    gap: 0.4rem;
    justify-items: start;
  }
  .repo-changes,
  .repo-conflicts {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 0.4rem;
  }
  .repo-conflicts li {
    display: grid;
    gap: 0.3rem;
  }
  .repo-path {
    overflow-wrap: anywhere;
  }
  .repo-token,
  .repo-load {
    display: grid;
    gap: 0.4rem;
  }
  .repo-token input {
    flex: 1 1 12rem;
    min-inline-size: 0;
  }
  .repo-soon {
    color: var(--warn);
  }
  .repo-forget {
    justify-self: start;
    color: var(--bad);
  }
  button,
  select,
  input {
    min-block-size: 24px;
  }
  button {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    color: inherit;
    padding: 0.2rem 0.7rem;
    cursor: pointer;
  }
  button.primary {
    background: var(--accent);
    color: var(--accent-text);
    border-color: var(--accent);
  }
  button.danger {
    background: var(--bad);
    color: var(--accent-text);
    border-color: var(--bad);
  }
  button:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .repo-dialog {
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface);
    color: var(--text);
    max-inline-size: min(28rem, calc(100vw - 2rem));
  }
  .repo-dialog p {
    margin: 0.5rem 0;
  }
  @media (pointer: coarse) {
    button,
    select,
    input {
      min-block-size: 44px;
    }
  }
</style>
