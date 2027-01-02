// The part of the choice of a GitHub repository (`GithubPicker.svelte`) that needs no page: the address a person types,
// the search in the list, and what went wrong as one word. The picker asks a source the app hands it: a hub that asks
// `gh` on its computer (appkit-hub, `github.rs`), or a phone app with appkit-web/github. It knows no token.

/** A repository of the list. */
export interface GithubRepo {
  /** `<account>/<repo>`. */
  name: string;
  private: boolean;
  description: string | null;
  /** When it was changed last (ms since 1970); `null`: not known. */
  changedAt: number | null;
}

/** Who is signed in, and what they can open (the one changed last first). */
export interface GithubAccount {
  login: string;
  repos: readonly GithubRepo[];
  /** There are more than the list holds. */
  more: boolean;
}

/** What to do with the repository a person chose: nothing said yet; the clone that is there; a new one. */
export type GithubStep = 'choose' | 'existing' | 'clone';

/**
 * What came of a choice: it is `done` (the app goes on with it), a clone is there already (`where`: words for the
 * person, not a whole path) and the person says which, or the person `cancelled` the dialog of the system.
 */
export type GithubOutcome = { state: 'done' } | { state: 'existing'; where: string } | { state: 'cancelled' };

/** What the picker asks the app. Each may reject with an error that has a `kind` (`githubProblem`). */
export interface GithubSource {
  account: (signal: AbortSignal) => Promise<GithubAccount>;
  /** `signal` ends it: the person closed the picker. */
  choose: (repo: string, step: GithubStep, signal: AbortSignal) => Promise<GithubOutcome>;
  /**
   * Let the person sign in where nobody is: `code` is what they type on github.com/login/device, `done` resolves once
   * GitHub took it. Without it the picker only says that nobody is signed in.
   */
  signIn?: (signal: AbortSignal) => Promise<{ code: string; done: Promise<void> }>;
}

/** The page of GitHub that takes a one-time code. Fixed here: an address is never taken from an answer. */
export const DEVICE_URL = 'https://github.com/login/device';

const PROBLEMS = [
  'no_gh',
  'signed_out',
  'offline',
  'rate_limited',
  'no_git',
  'not_found',
  'taken',
  'folder',
  'name',
  'refused',
  'failed',
] as const;
/** Why it did not work, in the words of the hub (`Problem::word`); `refused`: the app's own reason, in its message. */
export type GithubProblem = (typeof PROBLEMS)[number];

/** The words of appkit-web/github for the same. */
const OTHER_WORDS: Record<string, GithubProblem> = {
  unreachable: 'offline',
  timeout: 'offline',
  unauthorized: 'signed_out',
  forbidden: 'not_found',
  'not-found': 'not_found',
  'rate-limited': 'rate_limited',
};

/** The problem of an error by its `kind`, and the app's reason when it refused the repository. */
export function githubProblem(error: unknown): { problem: GithubProblem; reason: string } {
  const { kind, message } = (typeof error === 'object' && error !== null ? error : {}) as { kind?: unknown; message?: unknown };
  const word = typeof kind === 'string' ? kind : '';
  const problem = PROBLEMS.find((p) => p === word) ?? (Object.hasOwn(OTHER_WORDS, word) ? OTHER_WORDS[word] : undefined) ?? 'failed';
  return { problem, reason: problem === 'refused' && typeof message === 'string' ? message : '' };
}

/** The routes of an app over `appkit_hub::github`. */
export type GithubRoute = 'github_account' | 'github_choose' | 'github_job' | 'github_stop' | 'github_sign_in';

/** How the page of an app reaches its hub, and what the app does with the end of a choice. */
export interface GithubHub {
  /** `POST` the body to the route of the app of that name and give back the JSON of its answer. */
  post: (route: GithubRoute, body: object, signal?: AbortSignal) => Promise<unknown>;
  /** The app has the route `github_sign_in` (`appkit_hub::github::SignIns`): the picker offers to sign in. */
  signIn?: boolean;
  /** The hub has the folder: the answer of the hub with what the app put into it. */
  chosen: (answer: Record<string, unknown>) => void | Promise<void>;
  /** The sentence for the app's own word of a refusal (`no_vault`). */
  refusal: (word: string) => string;
}

type Answer = Record<string, unknown>;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function answerOf(value: unknown): Answer {
  const answer = (typeof value === 'object' && value !== null ? value : {}) as Answer;
  if (typeof answer['problem'] !== 'string') return answer;
  throw Object.assign(new Error(text(answer['reason'])), { kind: answer['problem'] });
}

function repoOf(value: unknown): GithubRepo[] {
  const repo = (typeof value === 'object' && value !== null ? value : {}) as Answer;
  const name = text(repo['name']);
  if (parseRepoAddress(name) === null) return [];
  const at = Date.parse(text(repo['pushed_at']));
  return [
    { name, private: repo['private'] === true, description: text(repo['description']) || null, changedAt: Number.isNaN(at) ? null : at },
  ];
}

/**
 * The source of a page whose hub asks GitHub (appkit-hub, `github`): the hub starts a choice (`github_choose`) and the
 * page asks for its end (`github_job`) until it comes, because a clone takes longer than a request may. A choice the
 * person gives up is stopped at the hub (`github_stop`); one whose page is gone ends there by itself.
 */
export function githubHubSource(hub: GithubHub): GithubSource {
  return {
    ...(hub.signIn ? { signIn: (signal: AbortSignal) => hubSignIn(hub, signal) } : {}),
    async account(signal) {
      const answer = answerOf(await hub.post('github_account', {}, signal));
      return {
        login: text(answer['login']),
        repos: (Array.isArray(answer['repos']) ? answer['repos'] : []).flatMap(repoOf),
        more: answer['more'] === true,
      };
    },
    async choose(repo, step, signal) {
      // Not with the signal: a start that is given up on its way would leave a choice nobody knows the name of.
      const job = text(answerOf(await hub.post('github_choose', { repo, step }))['job']);
      try {
        for (;;) {
          signal.throwIfAborted();
          const answer = answerOf(await hub.post('github_job', { job }, signal));
          if (answer['state'] === 'working') continue;
          if (answer['state'] === 'existing') return { state: 'existing', where: text(answer['where']) };
          if (answer['state'] === 'cancelled') return { state: 'cancelled' };
          if (answer['state'] !== 'done') throw new Error('the hub gave no answer that is known');
          await hub.chosen(answer);
          return { state: 'done' };
        }
      } catch (error) {
        if (signal.aborted) void hub.post('github_stop', { job }).catch(() => undefined);
        const { problem, reason } = githubProblem(error);
        throw problem === 'refused' ? Object.assign(new Error(hub.refusal(reason)), { kind: 'refused' }) : error;
      }
    },
  };
}

/** The sign-in of `gh` on the computer of the hub. Given up, it is stopped there. */
async function hubSignIn(hub: GithubHub, signal: AbortSignal): Promise<{ code: string; done: Promise<void> }> {
  // Not with the signal, as with a choice: the name is needed to stop it.
  const started = answerOf(await hub.post('github_sign_in', { step: 'start' }));
  const job = text(started['job']);
  const code = text(started['code']);
  const stop = (): void => void hub.post('github_sign_in', { step: 'stop', job }).catch(() => undefined);
  if (signal.aborted || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) {
    stop();
    signal.throwIfAborted();
    throw new Error('the hub gave no code');
  }
  const waiting = async (): Promise<void> => {
    try {
      for (;;) {
        signal.throwIfAborted();
        const answer = answerOf(await hub.post('github_sign_in', { step: 'wait', job }, signal));
        if (answer['state'] === 'done') return;
        if (answer['state'] !== 'working') throw new Error('the hub gave no answer that is known');
      }
    } catch (error) {
      if (signal.aborted) stop();
      throw error;
    }
  };
  const done = waiting();
  // Whoever gave up does not wait for the end any more.
  done.catch(() => undefined);
  return { code, done };
}

/** A repository as appkit-web/github gives it. */
export interface GithubClientRepo {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  canPush: boolean;
  description: string | null;
  changedAt: number | null;
}

/** The part of the client of appkit-web/github that a choice needs (its `GitHubClient` fits as it is). */
export interface GithubReader {
  viewer: () => Promise<{ login: string }>;
  repoList: () => Promise<{ repos: readonly GithubClientRepo[]; more: boolean }>;
  repo: (fullName: string) => Promise<GithubClientRepo>;
}

/** What a page without a hub hands in: a client for its token, and what it does with a repository. */
export interface GithubPage {
  /** A client whose requests end with the signal (`github({ token, signal })`); `null`: no token is kept. */
  client: (signal: AbortSignal) => GithubReader | null | Promise<GithubReader | null>;
  /**
   * The person chose: the app loads it, or asks for more first. An error with the `kind` `refused` is said with its
   * message (not a vault, no reports), and the list stays.
   */
  chosen: (repo: GithubClientRepo, signal: AbortSignal) => void | Promise<void>;
}

/**
 * The source of a page that asks GitHub itself (a phone app, with appkit-web/github and a token the app keeps). This
 * source sees no token. A repository that is not in the list, typed as an address, is asked for at GitHub before it
 * counts as chosen. There are no clones here, so a choice ends with `done`.
 */
export function githubClientSource({ client, chosen }: GithubPage): GithubSource {
  let listed: readonly GithubClientRepo[] = [];
  async function reader(signal: AbortSignal): Promise<GithubReader> {
    const got = await client(signal);
    signal.throwIfAborted();
    if (got === null) throw Object.assign(new Error('no token'), { kind: 'signed_out' });
    return got;
  }
  return {
    async account(signal) {
      listed = [];
      const github = await reader(signal);
      try {
        const [{ login }, { repos, more }] = await Promise.all([github.viewer(), github.repoList()]);
        signal.throwIfAborted();
        listed = repos.filter((r) => parseRepoAddress(r.fullName) !== null);
        return {
          login,
          more,
          repos: listed.map((r) => ({ name: r.fullName, private: r.private, description: r.description, changedAt: r.changedAt })),
        };
      } catch (error) {
        // "It does not exist, or you may not see it" is the sentence for one repository, not for the list.
        throw githubProblem(error).problem === 'not_found' ? Object.assign(new Error('the list is refused'), { kind: 'failed' }) : error;
      }
    },
    async choose(name, _step, signal) {
      const same = name.toLowerCase();
      const repo = listed.find((r) => r.fullName.toLowerCase() === same) ?? (await (await reader(signal)).repo(name));
      signal.throwIfAborted();
      await chosen(repo, signal);
      return { state: 'done' };
    },
  };
}

const HOST = 'https://github.com/';

/**
 * The repository a person named, as `<account>/<repo>`: typed so, or as `https://github.com/<account>/<repo>` (also with
 * the `.git` or the one `/` at its end that a copied address has). `null` for anything else: another host, a port, a
 * name or password in the address, a page inside the repository. The hub checks again with the same rules
 * (`RepoAddress`); `schemas/repo-address.cases.json` holds both to the same answers.
 */
export function parseRepoAddress(text: string): string | null {
  let path = text.trim();
  if (path.slice(0, HOST.length).toLowerCase() === HOST) {
    path = path.slice(HOST.length).replace(/\/$/, '').replace(/\.git$/, '');
  }
  const match = /^([A-Za-z0-9_][A-Za-z0-9_-]{0,99})\/([A-Za-z0-9._-]{1,100})$/.exec(path);
  return match && !['.', '..', '.git'].includes((match[2] ?? '').toLowerCase()) ? path : null;
}

/** The repositories with every word of the query in their name or description, those with it in the name first. */
export function searchRepos(repos: readonly GithubRepo[], query: string): GithubRepo[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...repos];
  const inName: GithubRepo[] = [];
  const elsewhere: GithubRepo[] = [];
  for (const repo of repos) {
    const name = repo.name.toLowerCase();
    const all = `${name} ${(repo.description ?? '').toLowerCase()}`;
    if (words.every((w) => name.includes(w))) inName.push(repo);
    else if (words.every((w) => all.includes(w))) elsewhere.push(repo);
  }
  return [...inName, ...elsewhere];
}

/** The words of the picker, from the app's dictionary (`kit.github.*` of `kitTexts`). Holes `{x}` are filled by it. */
export interface GithubPickerLabels {
  title: string;
  close: string;
  account: string;
  loading: string;
  search: string;
  list: string;
  private: string;
  changed: string;
  count: string;
  more: string;
  none: string;
  empty: string;
  listEnds: string;
  address: string;
  addressHint: string;
  addressWrong: string;
  open: string;
  retry: string;
  working: string;
  stop: string;
  existing: string;
  useExisting: string;
  cloneAnew: string;
  back: string;
  /** Signing in through the hub (`GithubSource.signIn`): that nobody is signed in, the button, and the code. */
  signedOut: string;
  signIn: string;
  code: string;
  copy: string;
  copied: string;
  devicePage: string;
  codeHint: string;
  codeWaiting: string;
  problems: Record<GithubProblem, string>;
}

/** The labels of the picker from a lookup of the kit's keys (`(key) => lookup(dictionary, key)`). */
export function githubPickerLabels(t: (key: string) => string): GithubPickerLabels {
  const k = (name: string): string => t(`kit.github.${name}`);
  return {
    title: k('title'),
    close: k('close'),
    account: k('account'),
    loading: k('loading'),
    search: k('search'),
    list: k('list'),
    private: k('private'),
    changed: k('changed'),
    count: k('count'),
    more: k('more'),
    none: k('none'),
    empty: k('empty'),
    listEnds: k('list_ends'),
    address: k('address'),
    addressHint: k('address_hint'),
    addressWrong: k('address_wrong'),
    open: k('open'),
    retry: k('retry'),
    working: k('working'),
    stop: k('stop'),
    existing: k('existing'),
    useExisting: k('use_existing'),
    cloneAnew: k('clone_anew'),
    back: k('back'),
    signedOut: k('signed_out'),
    signIn: k('sign_in'),
    code: k('code'),
    copy: k('copy'),
    copied: k('copied'),
    devicePage: k('device_page'),
    codeHint: k('code_hint'),
    codeWaiting: k('code_waiting'),
    problems: Object.fromEntries(PROBLEMS.map((p) => [p, k(`problem.${p}`)])) as Record<GithubProblem, string>,
  };
}

/**
 * The labels of the picker for a page that asks GitHub itself: signing in is a token, not a program on a computer, and
 * nothing is cloned into a folder (`kit.github.phone.*`).
 */
export function githubPhoneLabels(t: (key: string) => string): GithubPickerLabels {
  const k = (name: string): string => t(`kit.github.phone.${name}`);
  const labels = githubPickerLabels(t);
  return {
    ...labels,
    empty: k('empty'),
    working: k('working'),
    problems: { ...labels.problems, signed_out: k('signed_out'), not_found: k('not_found') },
  };
}

/**
 * The labels of the picker for a page without a hub that holds its token only while it is open (`kit.github.web.*`
 * instead of the words of a phone, which keeps one).
 */
export function githubWebLabels(t: (key: string) => string): GithubPickerLabels {
  const labels = githubPhoneLabels(t);
  return { ...labels, problems: { ...labels.problems, signed_out: t('kit.github.web.signed_out') } };
}

/** The words of the field for a token (`GithubToken.svelte`). */
export interface GithubTokenLabels {
  signIn: string;
  signInHint: string;
  token: string;
  tokenWhere: string;
  revoke: string;
  showToken: string;
  saveToken: string;
}

/** The words of the field on a page that holds the token only while it is open. */
export function githubWebTokenLabels(t: (key: string) => string): GithubTokenLabels {
  return {
    signIn: t('kit.repo.sign_in'),
    signInHint: t('kit.repo.hint.sign_in'),
    token: t('kit.repo.token'),
    tokenWhere: t('kit.github.web.token_where'),
    revoke: t('kit.repo.revoke'),
    showToken: t('kit.repo.show_token'),
    saveToken: t('kit.repo.save_token'),
  };
}
