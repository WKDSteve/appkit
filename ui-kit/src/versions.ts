// What an app is made of, as data: the app itself (version, commit, date, channel, release), the parts it is built with
// (the kit), every engine it carries (the commit it was tested with against the one that answers), and where it runs.
// `VersionsPanel.svelte` shows it; `versionsText` is the same as a text to paste into a report. Plain functions, no DOM.
//
// The app fills it: at build time from its lock files and the `version.json` of its build, at run time from what the
// hub and the engine say. Nothing here asks anybody. No value is trusted to be a version: each is cut to one short line,
// a commit is a link only when it is one, and a value that looks like a path of the machine is not shown.

import { isHttps } from './docs';

/** The app itself. `null` is "not known", never a guess. */
export interface VersionsApp {
  name: string;
  /** The version the program reports (SemVer); `null` when no release gave it one. */
  version: string | null;
  /** The commit it was built from. */
  commit: string | null;
  /** The number of the build (the CI run), when the build knows it. */
  buildNumber?: string | null;
  /** When it was built or published (ISO 8601). */
  date: string | null;
  /** The channel of a rolling build (`latest`, `nightly`, `stable`), as `version.json` of the build names it. */
  channel: string | null;
  /** The tag of a version release (`v1.2.3`). */
  tag: string | null;
  /** The repository (https): commits and the release are linked there. */
  repo?: string | null;
}

/** Something the app is built with and that runs as part of it (the kit). */
export interface VersionsPart {
  name: string;
  version: string | null;
  commit: string | null;
  repo?: string | null;
}

/** An engine or plugin the app carries or talks to. */
export interface VersionsEngine {
  name: string;
  repo?: string | null;
  /** The commit the lock file pins: what this build was tested with. */
  pinned: string | null;
  /** The commit of the engine that answers; `null` while none does. */
  running: string | null;
  /** The version the running engine reports. */
  version: string | null;
  /** What runs it (`Neovim 0.12.2`, `Lua 5.4 in the page`). */
  runtime?: string | null;
  /** Why the engine did not answer, as the app words it. */
  problem?: string | null;
}

export type VersionsVariant = 'desktop' | 'web' | 'mobile';

export interface Versions {
  app: VersionsApp;
  parts: readonly VersionsPart[];
  engines: readonly VersionsEngine[];
  env: { variant: VersionsVariant; os: string | null; arch: string | null };
}

/** A commit as git, an engine or a lock file names it: 7 to 40 hex digits. */
const COMMIT = /^[0-9a-f]{7,40}$/i;
/** A tag or a channel as part of an address: letters, digits, dot, hyphen, underscore; no slash, never `..`. */
const TAG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** The channels of a rolling build, each a pre-release of that name. */
export const CHANNELS: readonly string[] = ['latest', 'nightly', 'stable'];
/** A drive letter, a UNC share, or one of the folders a home directory lies in. */
const PATH = /[A-Za-z]:[\\/]|\\\\|[\\/](users|home|var|tmp|private|mnt|appdata)[\\/]/i;

/**
 * A value as one short line: control and format characters and line breaks are spaces, at most 120 characters.
 * `null` for nothing, and for a value that names a path of the machine: the text is pasted into a public report.
 */
export function word(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const clean = value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean === '' || PATH.test(clean)) return null;
  return clean.slice(0, 120);
}

/** Is it a commit? */
export function isCommit(value: string | null | undefined): value is string {
  return typeof value === 'string' && COMMIT.test(value);
}

/** A commit cut to seven digits; any other word as `word` leaves it. */
export function shortCommit(value: string | null | undefined): string | null {
  return isCommit(value) ? value.slice(0, 7).toLowerCase() : word(value);
}

/**
 * Does the engine that answers match the commit the build was tested with? `null` when one of the two is unknown or
 * no commit: a word that is no commit says nothing about a difference, so it is no warning either.
 */
export function pinMatch(running: string | null | undefined, pinned: string | null | undefined): boolean | null {
  if (!isCommit(running) || !isCommit(pinned)) return null;
  const a = running.toLowerCase();
  const b = pinned.toLowerCase();
  return a.startsWith(b) || b.startsWith(a);
}

const base = (repo: string | null | undefined): string | null => (repo && isHttps(repo) ? repo.replace(/\/+$/, '') : null);

/** The page of a commit in its repository; `null` unless the repository is https and the commit one. */
export function commitUrl(repo: string | null | undefined, commit: string | null | undefined): string | null {
  const root = base(repo);
  return root && isCommit(commit) ? `${root}/commit/${commit.toLowerCase()}` : null;
}

/**
 * The release a build came from: the tag of a version release, else the pre-release of its channel. `null` for a build
 * that came from neither (built on this machine): no tag is made up for it.
 */
export function releaseOf(app: Pick<VersionsApp, 'tag' | 'channel'>): string | null {
  if (app.tag && TAG.test(app.tag)) return app.tag;
  if (app.channel && CHANNELS.includes(app.channel)) return app.channel;
  return null;
}

/** The page of that release; `null` without a release or an https repository. */
export function releaseUrl(app: Pick<VersionsApp, 'tag' | 'channel' | 'repo'>): string | null {
  const root = base(app.repo);
  const release = releaseOf(app);
  return root && release ? `${root}/releases/tag/${release}` : null;
}

/** The day of an ISO date (`2026-11-01`); any other value as `word` leaves it. */
export function dayOf(date: string | null | undefined): string | null {
  const clean = word(date);
  const m = clean === null ? null : /^(\d{4}-\d{2}-\d{2})(?:[T ]|$)/.exec(clean);
  return m ? (m[1] as string) : clean;
}

/** The words of the panel and of the text. */
export interface VersionsLabels {
  title: string;
  app: string;
  version: string;
  commit: string;
  buildNumber: string;
  date: string;
  channel: string;
  release: string;
  /** In place of a release for a build that came from none and knows no commit: built on a developer's machine. */
  localBuild: string;
  /** In place of a release for a build of a known commit that belongs to none (the run of a CI, a page built for a site). */
  noRelease: string;
  builtWith: string;
  engines: string;
  running: string;
  pinned: string;
  runtime: string;
  /** While no engine answers. */
  notRunning: string;
  same: string;
  differs: string;
  environment: string;
  variant: string;
  desktop: string;
  web: string;
  mobile: string;
  system: string;
  unknown: string;
  copy: string;
  copied: string;
  copyFailed: string;
}

/** The labels out of the app's dictionary (`{ ...kitTexts.en, ...appTexts }`): the `kit.versions.*` keys. */
export function versionsLabels(t: (key: string) => string): VersionsLabels {
  const k = (name: string): string => t(`kit.versions.${name}`);
  return {
    title: k('title'),
    app: k('app'),
    version: k('version'),
    commit: k('commit'),
    buildNumber: k('build_number'),
    date: k('date'),
    channel: k('channel'),
    release: k('release'),
    localBuild: k('local_build'),
    noRelease: k('no_release'),
    builtWith: k('built_with'),
    engines: k('engines'),
    running: k('running'),
    pinned: k('pinned'),
    runtime: k('runtime'),
    notRunning: k('not_running'),
    same: k('same'),
    differs: k('differs'),
    environment: k('environment'),
    variant: k('variant'),
    desktop: k('desktop'),
    web: k('web'),
    mobile: k('mobile'),
    system: k('system'),
    unknown: k('unknown'),
    copy: k('copy'),
    copied: k('copied'),
    copyFailed: k('copy_failed'),
  };
}

/** One row of a group: a label and its value, with a link when the value has a page. */
export interface VersionsRow {
  key: string;
  label: string;
  value: string;
  /** The value is a commit, a version or a tag: shown as code, not translated. */
  code: boolean;
  href: string | null;
  /** `differs` marks the row the eye must find. */
  state?: 'same' | 'differs';
}

/** A group of rows under a heading. */
export interface VersionsGroup {
  key: string;
  heading: string;
  rows: VersionsRow[];
  /** What the group says as a whole, under its rows (the engine matches its pin, or does not). */
  note?: { text: string; state: 'same' | 'differs' };
}

const system = (env: Versions['env']): string | null => {
  const parts = [word(env.os), word(env.arch)].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(' ') : null;
};

/** The groups the panel shows, in order: the app, what it is built with, each engine, where it runs. */
export function versionsGroups(v: Versions, l: VersionsLabels): VersionsGroup[] {
  const row = (key: string, label: string, value: string | null, more: Partial<VersionsRow> = {}): VersionsRow => ({
    key,
    label,
    value: value ?? l.unknown,
    code: value !== null && (more.code ?? false),
    href: value === null ? null : (more.href ?? null),
    ...(more.state ? { state: more.state } : {}),
  });
  const commit = (key: string, label: string, value: string | null | undefined, repo: string | null | undefined) =>
    row(key, label, shortCommit(value), { code: true, href: commitUrl(repo, value) });

  const release = releaseOf(v.app);
  const app: VersionsGroup = {
    key: 'app',
    heading: word(v.app.name) ?? l.app,
    rows: [
      row('version', l.version, word(v.app.version), { code: true }),
      commit('commit', l.commit, v.app.commit, v.app.repo),
      ...(word(v.app.buildNumber) ? [row('build', l.buildNumber, word(v.app.buildNumber), { code: true })] : []),
      row('date', l.date, dayOf(v.app.date)),
      ...(release && v.app.channel && release === v.app.channel ? [row('channel', l.channel, release, { code: true })] : []),
      release ? row('release', l.release, release, { code: true, href: releaseUrl(v.app) }) : row('release', l.release, isCommit(v.app.commit) ? l.noRelease : l.localBuild),
    ],
  };

  const groups: VersionsGroup[] = [app];
  if (v.parts.length > 0) {
    groups.push({
      key: 'parts',
      heading: l.builtWith,
      rows: v.parts.map((p, i) => {
        const version = word(p.version);
        const short = shortCommit(p.commit);
        const value = version && short ? `${version} (${short})` : (version ?? short);
        return row(`part-${i}`, word(p.name) ?? l.unknown, value, { code: true, href: commitUrl(p.repo, p.commit) });
      }),
    });
  }
  v.engines.forEach((e, i) => {
    const match = pinMatch(e.running, e.pinned);
    const problem = word(e.problem);
    const running = isCommit(e.running) || word(e.running) ? shortCommit(e.running) : null;
    const rows: VersionsRow[] = [
      running === null
        ? row('running', l.running, problem ?? l.notRunning)
        : row('running', l.running, running, {
            code: true,
            href: commitUrl(e.repo, e.running),
            ...(match === false ? { state: 'differs' as const } : {}),
          }),
      commit('pinned', l.pinned, e.pinned, e.repo),
      ...(word(e.version) ? [row('version', l.version, word(e.version), { code: true })] : []),
      ...(word(e.runtime) ? [row('runtime', l.runtime, word(e.runtime))] : []),
    ];
    groups.push({
      key: `engine-${i}`,
      heading: word(e.name) ?? l.engines,
      rows,
      ...(match === null ? {} : { note: { text: match ? l.same : l.differs, state: match ? ('same' as const) : ('differs' as const) } }),
    });
  });
  groups.push({
    key: 'env',
    heading: l.environment,
    rows: [row('variant', l.variant, l[v.env.variant]), row('system', l.system, system(v.env))],
  });
  return groups;
}

/**
 * Everything as a text for a report: one line per row, a blank line between the groups. Commits are written out in
 * full (a short one may become ambiguous), and no line holds a path of the machine.
 */
export function versionsText(v: Versions, l: VersionsLabels): string {
  const full = (value: string | null | undefined): string => (isCommit(value) ? value.toLowerCase() : (word(value) ?? l.unknown));
  const groups = versionsGroups(v, l);
  const whole: Record<string, string> = { 'app/commit': full(v.app.commit) };
  v.engines.forEach((e, i) => {
    if (isCommit(e.running)) whole[`engine-${i}/running`] = full(e.running);
    whole[`engine-${i}/pinned`] = full(e.pinned);
  });
  v.parts.forEach((p, i) => {
    const version = word(p.version);
    if (isCommit(p.commit)) whole[`parts/part-${i}`] = version ? `${version} (${full(p.commit)})` : full(p.commit);
  });
  return groups
    .map((g) =>
      [
        g.heading,
        ...g.rows.map((r) => `  ${r.label}: ${whole[`${g.key}/${r.key}`] ?? r.value}`),
        ...(g.note ? [`  ${g.note.text}`] : []),
      ].join('\n'),
    )
    .join('\n\n');
}
