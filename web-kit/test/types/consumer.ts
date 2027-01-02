// The kit's hand-written declarations (src/*.d.ts) against a consumer, the way an app calls them (tasks-desktop's
// ui/web/appkit-web.types.ts is the model). types.test.mjs only compares the exported names; this file makes a
// signature that no longer fits its callers fail. Nothing here runs: `pnpm check` (from web-kit/) type-checks it with
// the TypeScript of ui-kit (tsconfig.types.json). The imports go through the package's own name, so the `exports` map
// is checked too.

import {
  API,
  BLOB_BATCH,
  COMPARE_LIMIT,
  GitHubError,
  MAX_REPO_PAGES,
  MAX_TOKEN_NAME,
  TIMEOUT_MS,
  TOKEN_DAYS,
  base64ToBytes,
  bytesToBase64,
  github,
  splitRepo,
  tokenTemplateUrl,
  validBranch,
  writablePath,
  type BlobContent,
  type Change,
  type GitHubClient,
  type GitHubErrorKind,
  type Repo,
  type TreeFile,
} from '../../src/github.js';
import { githubFolder, type GithubFolder } from '../../src/github-folder.js';
import {
  META_FILE,
  META_SCHEMA,
  MAX_FILE_BYTES,
  MAX_FILES,
  WorkingCopyError,
  askToPersist,
  blobContents,
  gitBlobSha,
  workingCopy,
  type CopyInfo,
  type FileChange,
  type Source,
  type WorkingCopy,
  type WorkingCopyErrorKind,
} from '../../src/working-copy.js';
import {
  assemble,
  checkPartIds,
  CSP_STRICT,
  CSP_WASM_WORKER,
  inlineScript,
  inlineStyle,
  packPart,
  policyProblems,
  readDist,
  verify,
  verifyShell,
  writePage,
  type Bytes,
  type PageInput,
} from 'appkit-web/pack';
import {
  idbWrites,
  spyOnIndexedDb,
  violations,
  watchPage,
  type IdbWrite,
  type PageLike,
  type Watch,
} from 'appkit-web/e2e';
import {
  freePort,
  pairingLink,
  removeTree,
  sessionToken,
  stopChild,
  type ChildLike,
  type HubTarget,
  type RemoveOptions,
} from 'appkit-web/e2e-node';
import { canHighlight, highlight, type HighlightLanguage, type Run } from 'appkit-web/highlight';
import { languageForPath } from 'appkit-web/language';
import {
  displayName,
  grantAccess,
  idbKeyValue,
  MAX_RECENT,
  oneLine,
  permissionOf,
  pickerSupport,
  pickFolder,
  RecentFolders,
  type AccessMode,
  type DirHandle,
  type KeyValue,
  type PermissionState,
  type PickerWindow,
  type PickResult,
  type Recent,
  type Support,
  type WritableFileHandle,
  type WritableStreamLike,
} from 'appkit-web/folder';
import {
  folderOfFiles,
  inputFolderSupport,
  NoPathsError,
  pickFolderByInput,
  type InputDocument,
  type InputPick,
  type PickedFile,
  type PickedFolder,
} from 'appkit-web/folder-input';
import { folderCache, forgetFolderCache, noCache, type ValueStore } from 'appkit-web/folder-cache';
import { WATCH_MS, watchFolder, type Watcher, type WatchDeps } from 'appkit-web/watch';
import { MAX_BYTES, blocks, problems as refProblems, taskProblems } from 'appkit-web/code-ref';
import {
  bundleJson,
  checkout,
  childrenOf,
  gitFiles,
  lex,
  luaBundle,
  luaFiles,
  parseLock,
  requiresOf,
  stripComments,
  type LuaBundle,
  type LuaModuleReport,
} from 'appkit-web/lua-bundle';
import { SHIM_NOTICES, shimModules, vimShim, type ShimNotice } from 'appkit-web/vim-shim';
import {
  EngineVm,
  isDir,
  isFile,
  mkdirTree,
  removeTree as removeVmTree,
  type CallResult,
  type EngineBundle,
  type EngineDoor,
  type MemFs,
  type VmFactory,
} from 'appkit-web/lua-vm';
import {
  checkSelection,
  cutAtCharacter,
  DEFAULT_LIMITS,
  filesRecord,
  FolderLimitError,
  FolderMount,
  folderStamps,
  plainDir,
  portableName,
  readFileAt,
  readFolder,
  safeName,
  signatureOf,
  stampText,
  stubOf,
  stubPath,
  type FolderChanges,
  type FolderLimits,
  type FolderSelection,
  type LoadedFolder,
} from 'appkit-web/folder-files';
import {
  base64ByAtob,
  base64Bytes,
  gunzip,
  loadParts,
  PART_IDS as ENGINE_PARTS,
  startBlobWorker,
  unpack,
  WorkerClient,
  type EngineParts,
} from 'appkit-web/lua-client';
import { serveEmbeddedWasm, startWorker, WASM_URL, type WorkerScope } from 'appkit-web/lua-worker';
import { classic, WORKER_MODULES, workerSource } from 'appkit-web/worker-source';
import { makeBaseline, refusalOfPath, sha256Hex, writeBack, type Baseline, type WriteBackResult } from 'appkit-web/write-back';

// -- appkit-web/code-ref: the check of a code-ref/1 a page makes before it uses one ------------------------------------

const refReasons: string[] = refProblems('{"schema":"code-ref/1"}');
const refBlocks: string[] = blocks('```code-ref\n{}\n```');
const refTask: Array<[number, string[]]> = taskProblems('');
const refs = [MAX_BYTES, refReasons, refBlocks, refTask, refProblems(new Uint8Array(0))];

// -- appkit-web/pack, as an app's build script calls it ------------------------------------------------------------

const PART_IDS = ['worker', 'wasm', 'bundle', 'shim'] as const;
const bytes: Bytes = new Uint8Array([1, 2, 3]);
const parts: Record<string, Uint8Array> = Object.fromEntries(PART_IDS.map((id) => [id, bytes]));
const { css, js }: { css: string; js: string } = readDist('dist-web', 'index.web.html');
const input: PageInput = { css, js, partIds: PART_IDS, parts, csp: CSP_WASM_WORKER, title: 'app', comment: 'build' };
const html: string = assemble(input);
// A page without parts: partIds and parts may be left out.
assemble({ css: inlineStyle(css), js: inlineScript(js), csp: CSP_STRICT, title: 'a', comment: 'b' });
const problems: string[] = [
  ...verifyShell(html, { partIds: PART_IDS }),
  ...verifyShell(html),
  ...verify(html, { allowUrls: ['https://example.invalid/'] }),
  ...verify(html),
];
const loose: string[] = policyProblems(CSP_STRICT);
const ids: readonly string[] = checkPartIds(PART_IDS);
const packed: string = packPart(bytes);
const sha: string = writePage('dist-web', 'app.html', html);

// -- appkit-web/e2e, with a page shaped like Playwright's Page (the kit does not depend on Playwright) -------------

interface PlaywrightLikePage {
  on(event: 'request', listener: (request: { url(): string; method(): string; headers(): object }) => void): this;
  on(event: 'pageerror', listener: (error: Error) => void): this;
  on(event: 'console', listener: (message: { type(): string; text(): string; args(): unknown[] }) => void): this;
  on(event: 'close', listener: () => void): this;
  addInitScript(script: (() => void) | string, arg?: unknown): Promise<void>;
  evaluate<R>(fn: () => R | Promise<R>): Promise<R>;
}
declare const page: PlaywrightLikePage;
const like: PageLike = page;
async function watched(): Promise<[Watch, string[], IdbWrite[]]> {
  const watch: Watch = await watchPage(page, { pageUrl: 'file:///app.html' });
  await spyOnIndexedDb(page);
  const writes: IdbWrite[] = await idbWrites(page);
  const said: string[] = await violations(like);
  const all: string[] = [...watch.requests, ...watch.violations, ...watch.errors];
  const ops: IdbWrite['op'][] = ['put', 'add', 'clear', 'delete'];
  return [watch, [...said, ...all], writes.filter((w) => w.db !== '' && w.store !== '' && ops.includes(w.op))];
}

// -- appkit-web/folder, as a page picks and keeps its folder --------------------------------------------------------

declare const win: Window & PickerWindow;
const support: Support = pickerSupport(win);
const mode: AccessMode = 'readwrite';
async function folder(): Promise<[Recent[], PermissionState | 'gone', string]> {
  const picked: PickResult = await pickFolder(win, { id: 'app-export', mode });
  if (picked.kind !== 'picked') {
    return [[], 'gone', picked.kind === 'cancelled' ? 'cancelled' : picked.message];
  }
  const handle: DirHandle = picked.handle;
  const kv: KeyValue = idbKeyValue(indexedDB, 'app-web');
  const recent = new RecentFolders(kv, { max: MAX_RECENT, newId: () => 'id' });
  const kept: Recent = await recent.remember(handle, Date.now());
  await recent.forget(kept.id);
  const file: WritableFileHandle = await handle.getFileHandle('a.txt', { create: true });
  const stream: WritableStreamLike = await file.createWritable({ keepExistingData: false });
  await stream.write(bytes);
  await stream.close();
  for await (const entry of handle.values()) {
    if (entry.kind === 'file') await entry.getFile();
  }
  const state: PermissionState | 'gone' = (await permissionOf(handle, 'read')) ?? (await grantAccess(handle, mode));
  return [await recent.list(), state, displayName(handle.name) + oneLine(new Error('x'), 80) + oneLine('y')];
}

// -- appkit-web/folder-input, the folder of an `<input webkitdirectory>` --------------------------------------------

const doc: InputDocument = document;
const inputs: boolean = inputFolderSupport(document) && inputFolderSupport(undefined);
async function byInput(): Promise<PickedFolder | string> {
  const pick: InputPick = await pickFolderByInput(doc);
  switch (pick.kind) {
    case 'picked':
      return pick.folder;
    case 'failed':
      return pick.message;
    default:
      return pick.kind;
  }
}
declare const files: FileList;
const fromInput: PickedFolder = folderOfFiles(files);
const asPicked: ArrayLike<PickedFile> = files;
const counted: number = fromInput.count;
const noPaths: Error = new NoPathsError();

// -- appkit-web/folder-cache and appkit-web/watch -------------------------------------------------------------------

interface Snapshot {
  areas: string[];
}
declare const store: ValueStore<Snapshot>;
const cache: ValueStore<Snapshot> = folderCache(store, 'D:/notes', (v) => v.areas.length > 0);
const none: ValueStore<Snapshot> = noCache;
async function cached(): Promise<Snapshot | null> {
  await forgetFolderCache(store, 'D:/notes');
  await cache.save({ areas: [] });
  return (await cache.load()) ?? (await none.load());
}

const deps: WatchDeps = {
  signature: async () => 'sig',
  onChange: () => undefined,
  onError: (error) => void oneLine(error),
  intervalMs: WATCH_MS,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  onFocus: (listener) => {
    window.addEventListener('focus', listener);
    return () => window.removeEventListener('focus', listener);
  },
};
const watcher: Watcher = watchFolder('sig', deps);
async function look(): Promise<boolean> {
  const changed: boolean = await watcher.check();
  watcher.accept('sig2');
  watcher.stop();
  return changed;
}

export const checked = [
  problems,
  loose,
  ids,
  packed,
  sha,
  watched,
  support,
  folder,
  inputs,
  byInput,
  asPicked,
  counted,
  noPaths,
  cached,
  look,
  refs,
] as const;

// -- appkit-web/e2e-node, as an app's Playwright setup calls it ---------------------------------------------------------

const hubTarget: HubTarget = { exe: 'app-hub', env: (config) => ({ APP_CONFIG: config }), origin: 'http://127.0.0.1:1' };
const removeOptions: RemoveOptions = { tries: 3, pauseMs: 1, rm: () => undefined };
const child: ChildLike = { exitCode: null, signalCode: null, once: () => undefined, kill: () => undefined };
const nodeSide: Array<Promise<unknown>> = [
  removeTree('x', removeOptions),
  stopChild(child, 1),
  freePort(),
  sessionToken('cfg', hubTarget),
];
const link: string = pairingLink('cfg', hubTarget);

// -- appkit-web/github, as a phone page loads and writes a repository ---------------------------------------------------

const gh: GitHubClient = github({ token: 't', timeoutMs: 1000 });
const template: string = tokenTemplateUrl({ name: 'phone', write: true });
const keepWork = (path: string): boolean => path.startsWith('work/');
const ghCalls: Array<Promise<unknown>> = [
  gh.viewer(),
  gh.repos(),
  gh.repoList().then((l) => (l.more ? null : l.repos[0]?.changedAt)),
  gh.repo('o/r').then((r: Repo) => r.description),
  gh.head('o/r', 'main'),
  gh.tree('o/r', 'b'.repeat(40), keepWork),
  gh.blobs('o/r', ['a'.repeat(40)]).then((m) => {
    const blob: BlobContent | undefined = m.get('a'.repeat(40));
    return blob && 'text' in blob ? blob.text : null;
  }),
  gh.changed('o/r', 'a'.repeat(40), 'b'.repeat(40)).then((c: Change[] | null) => c?.length),
  gh.commit('o/r', 'main', 'a'.repeat(40), { headline: 'h' }, { additions: [{ path: 'a.md', text: 'x' }], deletions: ['b.md'] }),
];
const ghKind = (e: unknown): GitHubErrorKind | null => (e instanceof GitHubError ? e.kind : null);
const ghRepo: Repo | undefined = undefined;
const ghFile: TreeFile = { path: 'a', sha: 'a'.repeat(40), size: 1 };
const repoFolder: Promise<GithubFolder> = githubFolder(gh, 'me/vault', 'main', {
  keep: (path) => path.endsWith('.md'),
  load: (_path, size) => size < 1000,
  limits: { maxFiles: 10 },
});
export const repoFolderName: Promise<string> = repoFolder.then((f) => f.folder.name);
export const githubUse = [gh, template, ghCalls, ghKind, ghRepo, ghFile, splitRepo, validBranch, writablePath, bytesToBase64, base64ToBytes, API, TIMEOUT_MS, BLOB_BATCH, MAX_REPO_PAGES, COMPARE_LIMIT, MAX_TOKEN_NAME, TOKEN_DAYS] as const;


// -- appkit-web/working-copy, the copy of a repository or folder in the page's private storage -------------------------

declare const opfsRoot: import('../../src/folder.js').WritableDirHandle;
const wc: WorkingCopy = workingCopy({ root: opfsRoot, keep: keepWork });
const wcCalls: Array<Promise<unknown>> = [
  wc.info().then((i: CopyInfo | null) => (i?.source.kind === 'github' ? i.source.repo : i?.source.name)),
  wc.loadFromGitHub(gh, 'o/r', 'main', Date.now()),
  wc.loadFromFolder(opfsRoot).then((r) => r.skipped.notKept),
  wc.read('work/a.md'),
  wc.write('work/a.md', 'x'),
  wc.remove('work/a.md'),
  wc.list(),
  wc.status().then((s: FileChange[]) => s.map((c) => c.kind)),
  wc.pull(gh).then((p) => p.conflicts),
  wc.theirs('work/a.md'),
  wc.resolve('work/a.md', 'mine'),
  wc.commit(gh, { headline: 'h' }),
  wc.exportTo(opfsRoot),
  wc.forget(),
  gitBlobSha(new Uint8Array()),
  askToPersist(),
];
const wcKind = (e: unknown): WorkingCopyErrorKind | null => (e instanceof WorkingCopyError ? e.kind : null);
const wcSource: Source = { kind: 'folder', name: 'vault' };
export const workingCopyUse = [wc, wcCalls, wcKind, wcSource, META_SCHEMA, META_FILE, MAX_FILE_BYTES, MAX_FILES] as const;

// -- appkit-web/lua-bundle, as an app's build bundles its engine ---------------------------------------------------------

const lock: Record<string, string> = parseLock('commit = x', { commits: ['commit', 'lib_commit'] });
const engineDir: string = checkout('TASKS_ENGINE_DIR', 'tasks.nvim', { REPOS_DIR: 'r' });
const pinned: Map<string, Uint8Array> = gitFiles(engineDir, 'a'.repeat(40), ['lua/']);
const engineLua: Map<string, string> = luaFiles(engineDir, 'a'.repeat(40), ['lua/', 'standalone/']);
const made: LuaBundle = luaBundle({ sources: [engineLua], entries: ['x.api'], whole: ['x.core'], leftOut: ['x.c'], children: true });
const firstReport: LuaModuleReport | undefined = made.report[0];
const lexed = lex('return 1');
const code: string = stripComments('return 1', lexed.comments);
const needs: string[] = requiresOf(lexed.tokens).literal;
const json: string = bundleJson({ engine: lock, modules: made.modules });
export const luaBundleUse = [pinned, firstReport, code, needs, json, childrenOf(engineLua, 'x')] as const;

// -- appkit-web/vim-shim and appkit-web/lua-vm: an engine in the page -----------------------------------------------------

// The shape of wasmoon's LuaFactory as its own types give it (1.16.0), `any` and all.
declare class LuaFactoryLike {
  getLuaModule(): Promise<{ module: { FS: any } }>;
  createEngine(options?: { openStandardLibs?: boolean; injectObjects?: boolean; enableProxy?: boolean; traceAllocations?: boolean }): Promise<{
    global: { get(name: string): any; set(name: string, value: unknown): void; close(): void };
    doStringSync(script: string): any;
  }>;
}
const factory: VmFactory = new LuaFactoryLike();
const engineBundle: EngineBundle = { engine: lock, modules: { ...made.modules, ...shimModules() } };
const door: EngineDoor = { module: 'x.api', kind: 'x.error', plugin: 'x.nvim' };
const notice: ShimNotice | undefined = SHIM_NOTICES[0];
export async function engineUse(): Promise<CallResult> {
  const vm = await EngineVm.create({ factory, bundle: engineBundle, shim: vimShim(), door, log: (level, message) => console.log(level + 1, message) });
  const memory: MemFs = vm.fs;
  mkdirTree(memory, '/v');
  vm.mount({ '/v/a.md': new Uint8Array(), '/v/b.md': 'text' });
  if (isDir(memory.stat('/v').mode) && !isFile(memory.stat('/v').mode)) removeVmTree(memory, '/v');
  const answer = vm.call('list', JSON.stringify({ params: { limit: 5 } }), { rulesets: ['/v'], today: undefined });
  vm.close();
  return { text: answer.text + (notice?.license ?? ''), code: answer.code };
}
// @ts-expect-error a VM is made by `create`, which waits for the WASM
export const notByHand = () => new EngineVm();

// -- appkit-web/folder-files: the picked folder, in the VM ----------------------------------------------------------------

const select: FolderSelection = {
  dir: (path, siblings) => (path.endsWith('/assets') && siblings?.length !== 0 ? 'all' : plainDir(path)),
  file: (path) => path.endsWith('.md'),
  stub: (path, size) => path.includes('/assets/') && size > 0,
};
const limits: Partial<FolderLimits> = { maxFiles: DEFAULT_LIMITS.maxFiles };
export async function folderUse(memory: MemFs): Promise<FolderChanges | string> {
  let loaded: LoadedFolder;
  try {
    loaded = await readFolder(opfsRoot, select, limits);
  } catch (e) {
    return e instanceof FolderLimitError ? e.limit : 'unread';
  }
  const mount = new FolderMount(memory, '/folder');
  mount.load(loaded.files);
  const one = await readFileAt(opfsRoot, 'a.md', 10, true);
  const text = one === 'missing' || one === 'too_large' ? null : cutAtCharacter(one.bytes);
  const seen: string = signatureOf(await folderStamps(opfsRoot, checkSelection(select)));
  const changed = mount.changes();
  mount.accept(changed);
  const names = [safeName('a'), portableName('nul'), stubPath(stubOf('a')), stampText(1, undefined), text?.byteLength];
  return names.length > 9 ? seen + Object.keys(filesRecord(loaded.files)).length : changed;
}
// @ts-expect-error a folder is read with a selection, never as a whole by default
export const withoutSelection = () => readFolder(opfsRoot);

// -- appkit-web/write-back: the change, back into the folder --------------------------------------------------------------

export async function writeBackUse(loaded: LoadedFolder, mount: FolderMount): Promise<string> {
  const baseline: Baseline = await makeBaseline(loaded, sha256Hex);
  const changes = mount.changes();
  const files = new Map([...changes.added, ...changes.modified].map((path) => [path, mount.read(path) ?? new Uint8Array()]));
  const result: WriteBackResult = await writeBack({
    root: opfsRoot,
    select,
    baseline,
    changes,
    files,
    refuse: ({ removed, baseline: before }) => (removed.some((path) => before.get(path)?.stub) ? 'not this one' : null),
  });
  if (result.status === 'written') mount.accept(changes);
  if (result.status === 'conflict') return result.conflicts.map((c) => c.path + c.reason).join();
  return refusalOfPath(select, 'a.md') ?? result.status;
}

// -- appkit-web/highlight and language: the colours of a text ------------------------------------------------------------

export function colourUse(path: string, text: string): string {
  const known: HighlightLanguage = 'json';
  const lines: Run[][] = highlight(text, canHighlight(languageForPath(path)) ? languageForPath(path) : known);
  return lines.flat().map((run) => `${run.cls ?? 'plain'}:${run.text}`).join();
}

// -- appkit-web/worker-source, lua-worker and lua-client: the engine in a worker -----------------------------------------

export const workerText: string = workerSource({ loader: 'wasmoon' }) + classic('export const a = 1;') + WORKER_MODULES.join();
declare const workerSelf: WorkerScope;
startWorker(workerSelf, { factory: (url) => (url === WASM_URL ? factory : new LuaFactoryLike()) });
serveEmbeddedWasm(workerSelf, new ArrayBuffer(0));

export async function clientUse(loaded: LoadedFolder): Promise<CallResult> {
  const { worker, ...parts }: EngineParts = await loadParts((id) => document.getElementById(id)?.textContent ?? null);
  // a real Worker is the client's port
  const client = new WorkerClient(startBlobWorker(worker, window, (blob, urls) => urls.createObjectURL(blob)));
  client.onLog = (level, message) => console.log(level + 1, message);
  const ms: number = await client.init({ ...parts, door, uploadDir: '/home/web/upload' });
  const count: number = await client.mount('/folder', loaded.files);
  await client.stage({ 'a.png': new Uint8Array() });
  await client.unstage(['a.png']);
  const { changes, files } = await client.pendingFiles();
  await client.accept({ ...changes, removed: (await client.changes()).removed });
  const answer = await client.call('list', null, { root: '/folder' });
  client.close();
  const bytes = [base64Bytes('AA=='), base64ByAtob('AA=='), await gunzip(await unpack('AA=='))];
  return { ...answer, text: answer.text + ms + count + files.size + bytes.length + ENGINE_PARTS.length };
}
