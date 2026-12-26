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
}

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

/** How the page of an app reaches its hub, and what the app does with the end of a choice. */
export interface GithubHub {
  /** `POST` the body to the route of the app of that name and give back the JSON of its answer. */
  post: (route: 'github_account' | 'github_choose' | 'github_job' | 'github_stop', body: object, signal?: AbortSignal) => Promise<unknown>;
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
    problems: Object.fromEntries(PROBLEMS.map((p) => [p, k(`problem.${p}`)])) as Record<GithubProblem, string>,
  };
}
