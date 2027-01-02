<script lang="ts">
  // The storage tab of a phone app that keeps a folder or a repository itself (appkit-web/working-copy, through
  // appkit-web/github): where the copy comes from and how old it is, what the phone changed, the commit message, Commit
  // and push (a tap on a change shows its lines against the version read), Get from GitHub, the conflicts with a choice for each file, the token and when it runs out, and
  // Disconnect and delete behind a native dialog. Before anything is loaded it is the setup: pick a folder, or sign in
  // to GitHub (GitHub's page for a token of this app, since GitHub's sign-in sends no CORS), paste the token, choose a
  // repository in the window of `GithubPicker`, then its branch. The panel holds no data of its own: the app hands in the state of its copy and the actions, and
  // updates the state when an action resolved. What went wrong is one state with its next step (`repoProblem`).
  import { tick } from 'svelte';
  import { githubClientSource, type GithubClientRepo } from './github';
  import GithubPicker from './GithubPicker.svelte';
  import { fill } from './i18n';
  import { diffLines, foldSame, type DiffRow } from './linediff';
  import {
    problemStep,
    repoProblem,
    REVOKE_URL,
    TOKEN_SOON_DAYS,
    tokenDaysLeft,
    type RepoActions,
    type RepoChange,
    type RepoInfo,
    type RepoPanelLabels,
    type RepoProblem,
    type RepoToken,
  } from './repo';
  import { markHidden } from './text';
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
  let picking = $state(false);
  let chosen = $state.raw<GithubClientRepo | null>(null);
  let loadButton: HTMLButtonElement | undefined = $state();
  let branch = $state('');
  let edited = $state<string | null>(null);
  const commitText = $derived(edited ?? message);

  /** The rows of one opened change at most. */
  const MAX_ROWS = 5000;
  type Shown = { path: string } & (
    | { view: 'loading' | 'offline' | 'binary' }
    | { view: 'text'; rows: DiffRow[]; more: number; note: string }
  );
  // The one change that is open. `asked` drops the answer of a change that was closed or left in the meantime.
  let shown = $state<Shown | null>(null);
  let asked = 0;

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
    closeDiff();
    try {
      const result = await action();
      if (typeof result === 'string') done = result;
    } catch (error) {
      problem = repoProblem(error);
    } finally {
      busy = false;
    }
  }

  function closeDiff(): void {
    asked += 1;
    shown = null;
  }

  /** The text of one side; `null` for bytes that are no text. No file is the empty text. */
  function textOf(bytes: Uint8Array | null): string | null {
    if (bytes === null) return '';
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      return text.includes('\u0000') ? null : text;
    } catch {
      return null;
    }
  }

  async function openDiff(path: string): Promise<void> {
    const open = shown?.path === path;
    closeDiff();
    if (open || !actions.versions) return;
    const mine = asked;
    problem = null;
    shown = { path, view: 'loading' };
    try {
      const versions = await actions.versions(path);
      if (mine !== asked) return;
      const before = textOf(versions.before);
      const after = textOf(versions.after);
      if (before === null || after === null) {
        shown = { path, view: 'binary' };
        return;
      }
      const lines = diffLines(before, after);
      const rows = foldSame(lines);
      let note = '';
      if (lines.length === 0) note = labels.diffEmpty;
      else if (lines.every((line) => line.op === 'same')) note = labels.diffEndings;
      shown = { path, view: 'text', rows: note ? [] : rows.slice(0, MAX_ROWS), more: Math.max(0, rows.length - MAX_ROWS), note };
    } catch (error) {
      if (mine !== asked) return;
      const failed = repoProblem(error);
      if (failed.kind === 'offline' || (error as { kind?: unknown } | null)?.kind === 'not-stored') {
        shown = { path, view: 'offline' };
        return;
      }
      shown = null;
      problem = failed;
      last = () => openDiff(path);
    }
  }

  function step(kind: ReturnType<typeof problemStep>): void {
    if (kind === 'retry' && last) void run(last);
    else if (kind === 'renew') {
      problem = null;
      tokenOpen = true;
    } else if (kind === 'pull') void run(pull);
  }

  const source = githubClientSource({
    client: (signal) => actions.github(signal),
    chosen: (repo) => {
      chosen = repo;
      branch = repo.defaultBranch;
    },
  });

  function pick(): void {
    problem = null;
    done = '';
    tokenOpen = false;
    picking = true;
  }

  function fromGithub(): void {
    if (token) pick();
    else tokenOpen = true;
  }

  async function picked(): Promise<void> {
    picking = false;
    await tick();
    // With a repository chosen the next step is Load; otherwise the browser gives the focus back to where it was.
    if (chosen) loadButton?.focus();
  }

  function renewFromPicker(): void {
    picking = false;
    tokenOpen = true;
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
      if (!info) pick();
    });
  }

  function load(event: SubmitEvent): void {
    event.preventDefault();
    const repo = chosen?.fullName;
    const ref = branch.trim();
    if (!repo || ref === '') return;
    void run(async () => {
      await actions.load(repo, ref);
      chosen = null;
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
      chosen = null;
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

{#snippet difference(d: Shown)}
  {#if d.view !== 'text'}
    <p class="repo-note" role="status">
      {d.view === 'loading' ? labels.diffLoading : d.view === 'offline' ? labels.diffOffline : labels.diffBinary}
    </p>
  {:else if d.note}
    <p class="repo-note" role="status">{d.note}</p>
  {:else}
    <ol class="repo-diff" aria-label={fill(labels.diffOf, { path: d.path })}>
      {#each d.rows as row, i (i)}
        <li class="repo-line" data-op={row.op}>
          {#if row.op === 'skip'}
            <span class="repo-note">{fill(labels.diffSkipped, { n: row.count })}</span>
          {:else}
            <span class="repo-sign" aria-hidden="true">{row.op === 'add' ? '+' : row.op === 'del' ? '−' : ''}</span>
            {#if row.op === 'add'}
              <span class="repo-hidden">{labels.diffAdded}</span>
              <ins translate="no">{markHidden(row.text)}</ins>
            {:else if row.op === 'del'}
              <span class="repo-hidden">{labels.diffRemoved}</span>
              <del translate="no">{markHidden(row.text)}</del>
            {:else}
              <span translate="no">{markHidden(row.text)}</span>
            {/if}
          {/if}
        </li>
      {/each}
    </ol>
    {#if d.more > 0}
      <p class="repo-note">{fill(labels.diffMore, { n: d.more })}</p>
    {/if}
  {/if}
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
    {:else if chosen}
      <form class="repo-load" onsubmit={load}>
        <p>{labels.repo}: <strong class="repo-path" translate="no">{chosen.fullName}</strong></p>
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
        {#if !chosen.canPush && canSend}
          <p class="repo-note">{labels.readOnly}</p>
        {/if}
        <button bind:this={loadButton} type="submit" class="primary" disabled={busy || branch.trim() === ''}>{labels.load}</button>
      </form>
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
          <li>
            {#if actions.versions}
              <button
                type="button"
                class="repo-change"
                aria-expanded={shown?.path === change.path}
                onclick={() => void openDiff(change.path)}
              >
                <span class="repo-path">{change.path}</span> <span class="repo-kind">{kindLabel(change.kind)}</span>
              </button>
              {#if shown && shown.path === change.path}
                {@render difference(shown)}
              {/if}
            {:else}
              <span class="repo-path">{change.path}</span> <span class="repo-kind">{kindLabel(change.kind)}</span>
            {/if}
          </li>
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

{#snippet renewToken()}
  <button type="button" onclick={renewFromPicker}>{labels.renew}</button>
{/snippet}
{#if !info}
  <GithubPicker open={picking} labels={labels.picker} {source} {formatDate} signIn={renewToken} onclose={() => void picked()} />
{/if}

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
  button.repo-change {
    text-align: start;
  }
  .repo-diff {
    margin: 0.3rem 0 0;
    padding: 0;
    list-style: none;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    font-family: var(--mono);
  }
  .repo-line {
    display: grid;
    grid-template-columns: 1.5em minmax(0, 1fr);
    position: relative;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .repo-line[data-op='skip'] {
    display: block;
    padding-inline-start: 1.5em;
  }
  .repo-line[data-op='add'],
  .repo-line[data-op='del'] {
    background: var(--surface);
    font-weight: 600;
  }
  .repo-sign {
    text-align: center;
    -webkit-user-select: none;
    user-select: none;
  }
  .repo-line ins,
  .repo-line del {
    text-decoration: none;
  }
  .repo-hidden {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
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
    input {
      min-block-size: 44px;
    }
  }
</style>
