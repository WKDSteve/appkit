# appkit-web

The parts of an app's web variant that know no app. A web variant is one HTML file opened from disk (`file://`): no
server, no request of any kind, the data a folder the person picks (`github.js` alone speaks to the network, for a phone page that has it, and a page from disk does not import it). tasks-web was the first; testing-web followed.
Of the Lua engine in the browser the kit has the bundle of the engine's Lua sources (`lua-bundle.js`), the vim shim
(`vim-shim.js`), the engine in its VM (`lua-vm.js`) and in a worker (`lua-worker.js`, `lua-client.js`), and the folder
read into it and written back (`folder-files.js`, `write-back.js`); wasmoon itself and the routes of the hub answered in
the page stay with the app that has one.

Plain JavaScript with its types beside it (`<module>.d.ts`): Node runs the packer from an app's `node_modules`, where it
strips no types, and an app's bundler takes the browser modules as they are. No dependencies.

| What | Module |
|---|---|
| Packing the page: `assemble({ css, js, partIds, parts, csp, title, comment })` writes one file with the script and the style inline, each part (`partIds`, any number, also none: a worker, a WASM module, data) gzip-compressed as base64 in a `<script id="<part>" type="application/octet-stream">`, and the policy as a meta tag. `verifyShell(html, { partIds })` checks the page without the contents of its scripts and styles: no element with a `src`, `href`, `data`, `action`, ... (any loading attribute), no URL, no refresh, a policy that passes `policyProblems(csp)`, every named part there once, one inline module and no other script (each script tag compared as a whole). `policyProblems(csp)` refuses a policy that lets the page load or reach anything: `default-src`, `connect-src`, `base-uri` and `form-action` must each be `'none'` alone (in CSP a `'none'` next to another source is ignored), no directive may name a source other than `'unsafe-inline'`, `'wasm-unsafe-eval'`, `data:` and `blob:` (no address, no wildcard, no `'unsafe-eval'`, no `data:` script), and no directive outside the fetch directives (no `report-uri`); `assemble` throws on such a policy. An app that shows a repository of GitHub says `github: true` to `assemble`, `verifyShell`, `verify` and `policyProblems` and gives `withGithub(csp)`: then `connect-src` must be `https://api.github.com` alone, and no other address passes. `verify(html, { allowUrls })` is the same check for a page whose scripts are part of it (a probe). Two policies: `CSP_WASM_WORKER` (the one tasks-web ships: `'wasm-unsafe-eval'`, `worker-src blob:`) and `CSP_STRICT` for a page without WASM and worker (neither of the two; a worker falls back to `script-src`, which allows no `blob:`, so none can start). Both have `default-src 'none'`, `connect-src 'none'`, `base-uri 'none'`, `form-action 'none'`. `readDist(dist, index)` finds the one script and style of a `vite build`; `writePage(out, name, html)` writes the file and its `SHA256SUMS` | `pack.js` |
| The folder the page works in: `pickerSupport`, `pickFolder(win, { id, mode })` (the picker of the File System Access API, under the app's own id; cancelled, blocked and failed told apart), `permissionOf(handle, mode, waitMs)` and `grantAccess(handle, mode)` (the permission the browser asks again after a restart, `gone` for a folder that is not there any more; a browser that leaves `queryPermission` unanswered for `LOOK_WAIT_MS` is taken as `prompt`, `within(promise, ms, fallback)` is that limit), `RecentFolders` (the folders used before, newest first, one entry per folder, a stored list that is not trusted) and `idbKeyValue(factory, name, store)`, the IndexedDB they are kept in. Every local HTML file shares the origin `file://`, and with it IndexedDB and the stored handles with their permission: each app keeps its handles in a database of its own `name` (tasks-web: `tasks-web`, testing-web: `testing-web`), never in another app's. The handle types (`DirHandleLike`, `WritableDirHandle`, ...) are the parts of the API a reader and a writer use | `folder.js` |
| A folder chosen through `<input webkitdirectory>`, for the browsers without the picker (Firefox, Safari): `inputFolderSupport`, `pickFolderByInput(document)` and `folderOfFiles(files)`, the flat list of files made a read-only folder a reader walks like any other. No handle: nothing is written, kept or looked at again | `folder-input.js` |
| The look at the folder: `watchFolder(known, deps)` asks for the signature of the folder (the app's: sizes and times) when the window gets the focus back and every 30 seconds, one look at a time, and tells the app when it differs | `watch.js` |
| The cache of a page that works on any folder: `folderCache(store, folder, releases)` keeps one value named by its folder and gives it back only to that folder and only while `releases(value)` holds (asked at every read and write: what is not released now is neither written nor given back, and goes); a folder the browser could not remember (`null`) keeps nothing. `forgetFolderCache` drops it when the person forgets the folder. The store is the app's (`indexedDbStore` of appkit-ui/cache, in a database of the app's own name) | `folder-cache.js` |
| The browser tests (Playwright; the page comes in by argument, the kit does not depend on Playwright): `watchPage(page, { pageUrl })` records every request that leaves the page (the page itself, `blob:` and `data:` are not the network), every error of the page and, through `violations(page)`, every violation of its policy; `spyOnIndexedDb(page)` and `idbWrites(page)` record every write to IndexedDB with its database, so a test can show that another app's database stayed untouched | `e2e.js` |
| The Node side of the browser tests, for the Playwright setup of an app: `removeTree(path, { tries, pauseMs })` (a folder a process still holds is retried, then an error, never a silent leftover), `stopChild(child)` (ends it and waits), `freePort()`, and for the hub the tests run against `pairingLink(config, hub)` and `sessionToken(config, hub)`, with `hub = { exe, env(config), origin }`, the three things that differ between apps | `e2e-node.js` |
| The check of a `code-ref/1` before a page uses one: `problems(bytes or text)` names every reason to refuse it (never throws), `blocks(markdown)` finds the fenced `code-ref` blocks of a task body, `taskProblems(markdown)` checks each; `leavesRepo(path)` is the one path rule. A port of `tools/check-code-ref.py`, tested against the goldens of `schemas/code-ref/1` | `code-ref.js` |
| The colours of a text as data, for a page that draws them itself: `highlight(text, lang)` cuts every line into runs `{ text, cls? }` (no HTML: set each text with `textContent`), for JSON, CSV, TSV, YAML, TOML, INI, Lua and logs (`canHighlight(lang)`); every other language, XML too, gives runs without a class. `languageForPath(path)` names the language by the file's name. Made from `ui-kit` (`node tools/from-ui-kit.mjs`), which keeps the source; it reads no tables | `highlight.js`, `language.js` |
| A repository on GitHub, for a page with network: a phone page, or a packed page whose policy is opened for it (`withGithub` of `pack.js`): `github({ token, fetch, timeoutMs, signal })` speaks to `api.github.com` only (the one host of GitHub with CORS for another page) and gives `viewer()` (the login and when the token ends), `repoList()` (the repositories the token opens with description and last push, the one pushed to last first, and `more` when the list was cut at `MAX_REPO_PAGES`; `repos()` is the list alone), `repo(name)` (one by its name, also a public one that is not in the list), `head(repo, branch)`, `tree(repo, sha, keep)` (only the paths `keep` lets through; a tree GitHub cut short is `too-big`), `blobs(repo, shas)` (in GraphQL batches of `BLOB_BATCH`), `blobBytes`, `changed(repo, base, head)` (`null`: read the tree again) and `commit(repo, branch, expectedHead, message, changes)` (`createCommitOnBranch`: only on top of the head that was read, else `head-moved`, never a force; GitHub signs it). `tokenTemplateUrl({ name, write })` is GitHub's prefilled page for a fine-grained token (90 days, contents, metadata), since GitHub's sign-in sends no CORS. Every failure is a `GitHubError` with a `kind` (`unreachable`, `timeout`, `unauthorized`, `forbidden`, `not-found`, `rate-limited` with `resetAt`, `head-moved`, `too-big`, `refused`, `shape`); the token is in the Authorization header only, never in a URL or an error | `github.js` |
| A repository on GitHub as a folder that is only read, for a page that shows one without a clone: `githubFolder(gh, repo, branch, { keep, load, limits })` gives `{ folder, commit, files }`, in memory, the state of that one commit. `folder` is read like a picked one (`readFolder`, `readFileAt`) and has no method to write; its files tell no time. Only the paths `keep` lets through are there; those `load` names are fetched at once, the others (pictures) when they are read. Over a budget it throws `FolderLimitError` before a file is fetched | `github-folder.js` |
| A working copy in the page's private storage (Origin Private File System): `workingCopy({ root, keep })` loads a repository (`loadFromGitHub(gh, repo, branch)`) or a folder the person picked (`loadFromFolder(folder)`, no Git, hidden folders skipped), and only the paths `keep` lets through, which are neither fetched nor stored otherwise. `read`, `write`, `remove`, `list`; `status()` lists what the phone added, modified or deleted against the commit read (by Git blob id, `gitBlobSha`). `base(path, gh)` is the version read, for a comparison: the copy keeps it when a file is first written over or removed (only those, so it does not double in size; `status()` and a pull need no text), else `gh` fetches the blob and it is kept; `not-stored` without one and without `gh`. `pull(gh)` takes what only the repository changed and keeps what only the phone changed; a file both changed is a conflict that keeps both versions (`theirs(path)`, `resolve(path, 'mine' \| 'theirs')`) and blocks `commit(gh, message)`, which writes all changes in one commit on top of the commit read. `exportTo(folder)` writes the copy back to a folder, `forget()` deletes it, `askToPersist()` asks the browser to keep the storage. Operations run one after the other. Failures are a `WorkingCopyError` with a `kind` (`empty`, `full`, `conflicts`, `not-kept`, `no-repository`, `nothing`, `damaged`, `not-stored`); a moved branch stays the `GitHubError` `head-moved` | `working-copy.js` |
| The Lua sources of an engine for a VM in the page, at build time (Node, starts git): `gitFiles(dir, commit, prefixes)` and `luaFiles(dir, commit, prefixes)` read a pinned commit from the git objects, never from the working tree (module names as Lua finds them, `x.lua` before `x/init.lua`; a folder other than `lua/` is part of the name); `luaBundle({ sources, entries, whole, leftOut, children, strip })` is the closure of the entries over their literal requires (`require("x")`, `require "x"`, `pcall(require, "x")`; a require in a comment or a string is none), plus whole trees for requires by a name made at run time and, with `children`, the modules beside each one (lib.nvim's registries), from the first source that has a module; it drops the comments and keeps every line where it was, and reports per module its size, the requires it cannot follow and the `vim.*` names it uses (what the app's shim must answer). `parseLock(text, { commits })` reads the app's lock file (`key = value`, the commits full hashes), `checkout(envName, name)` finds a checkout, `bundleJson` writes the bundle with its modules sorted (same sources, same bytes). `lex`, `requiresOf`, `stripComments` and `childrenOf` are the parts | `lua-bundle.js` |
| The `vim` an engine sees in the page, at build time (Node): `vimShim()` is the Lua text (JSON, paths, files and descriptors over the VM's file system, SHA-256, `tolower`, character classes, the string and table helpers, `vim.glob` without lpeg, with Neovim's answers), `shimModules()` what the bundle needs beside the engine (`vim.inspect`, MIT, and LuaJIT's `bit`, of this kit), `SHIM_NOTICES` its licence for the page's notices. What a browser does not have raises an error that names it. **A folder is data, never code:** `dofile`, `loadfile`, `os.execute`, `io.popen` and the module search on disk are closed, `load` takes a text only with a plain environment of its own (`load(text, name, "t", {})`; with the globals it answers nil and why), and `debug` has no function left that hands the globals to it afterwards. That keeps an engine from running the folder's code by a slip; it is no wall against the engine's own code, which the app ships. A hostile glob does not hold the page: one whose `{}` stand for more than a million characters is refused | `vim-shim.js` |
| An engine in a Lua VM (wasmoon, Lua 5.4): `EngineVm.create({ factory, bundle, shim, door, env, log, now })`. The app hands in wasmoon's `LuaFactory` (the kit does not depend on it) and the `door` of its engine (`{ module: 'rules.api', kind: 'rules.error', plugin: 'rules.nvim' }`); `mount(files)` fills the VM's file system, `call(method, request, options)` answers one document as text and its error code, always a document: an engine that throws or cannot be loaded gives one of `door.kind`. `isDir`, `isFile`, `mkdirTree` and `removeTree` work on the VM's file system (`vm.fs`) | `lua-vm.js` |
| The files of the picked folder, for an engine in the page: `readFolder(root, select, limits)` reads what the app's selection takes (`{ dir(path), file(path), stub(path, size) }`, paths relative to the folder; `dir` may answer `'all'`, `plainDir` leaves out hidden folders and `node_modules`), in the same order on every machine. Names and sizes are untrusted: a name that is no plain segment and a file over the cap are skipped and reported, a folder over the budget (20,000 files, 256 MiB, 32 levels) is a `FolderLimitError`, never a part. `folderStamps` and `signatureOf` are the look for `watch.js` (sizes and times, no content), `readFileAt` one file by its path. A file whose content the VM does not need is a stub there (`stubOf`): its name, moved and removed like the file. `FolderMount` puts the files into the VM and says what the engine added, modified and removed since (`changes`, `read`, `accept`). `portableName` tells the names every system can hold | `folder-files.js` |
| What the engine changed, written into the folder: `writeBack({ root, select, baseline, changes, files, refuse })` first checks every file the change touches against what the page read (`makeBaseline`: time, size, SHA-256) and writes nothing on any difference (`conflict`); then writes new and changed files, removals last, with one more look right before each, and takes everything back when a step fails; then reads back what it wrote. The answer is always one of `written`, `conflict`, `refused`, `failed`, never an exception. Refused: what the selection does not read, a new name another system cannot hold (Windows: `nul.md`, `a.`, `a:b`), a file larger than the page reads, a folder moved away while it holds files the page never saw, and what the app's `refuse` names. The browser has no compare-and-swap: between the last look and the write a few milliseconds stay in which another program's change is not seen | `write-back.js` |
| The engine in a worker, the worker's side: `startWorker(self, { factory })` answers the client below: the engine is started from what the page hands in (`init`), a folder mounted, called, asked for its changes, and, with an `uploadDir`, given files of the page. One engine and one folder per worker; a mount that stops half way leaves no folder, so its missing files never read as removed. `serveEmbeddedWasm` answers the VM's loader from the bytes in hand, without a request | `lua-worker.js` |
| The page's side: `loadParts(read)` unpacks the four parts of the page (`PART_IDS`: worker, WASM, bundle, shim; written by `assemble`), `startBlobWorker(source, window, workerUrl)` starts the worker as a classic one from a blob, the only kind that starts on a page from disk (under Trusted Types the app's `workerUrl(blob, URL)` gives the value of its policy), and `WorkerClient` asks it: `init`, `mount`, `call`, `changes`, `pendingFiles`, `accept`, `stage`, `unstage`, `close`. No call that changes a file may run between `pendingFiles` and `accept` | `lua-client.js` |
| The script of the worker, at build time (Node): `workerSource({ loader })` makes one classic script of wasmoon's `dist/index.js` (the text, which the app brings with its licence) and the kit's modules; `classic(js)` turns a module into a part of one and refuses what it cannot | `worker-source.js` |

## Using it

An app depends on the folder of a tag of this repository, the same tag as `appkit-ui`:

```
pnpm add "git+https://github.com/WKDSteve/appkit.git#vX.Y.Z&path:web-kit"
```

pnpm writes that as `"appkit-web": "github:WKDSteve/appkit#vX.Y.Z&path:web-kit"`. The app keeps what is its own: the
parts and the policy of its page, its title, the id of its picker, the name of its database. tasks-desktop's
`ui/web/pack.mjs` and `ui/src/web/folder.ts` show the wiring:

```js
import { assemble, CSP_STRICT, verifyShell, writePage } from 'appkit-web/pack';

const html = assemble({ css, js, csp: CSP_STRICT, title: 'testing', comment: `testing-desktop web variant, build ${build}` });
const problems = verifyShell(html); // no part: none is expected
```

```ts
import { idbKeyValue, pickFolder, RecentFolders } from 'appkit-web/folder';

const recent = new RecentFolders(idbKeyValue(window.indexedDB, 'testing-web'));
const picked = await pickFolder(window, { id: 'testing-web-export', mode: 'read' });
```

### An engine in the page

At build time (Node) the app makes the four parts and hands them to `assemble` with `partIds: [...PART_IDS]` and
`CSP_WASM_WORKER`:

```js
const parts = {
  worker: Buffer.from(workerSource({ loader: readFileSync('node_modules/wasmoon/dist/index.js', 'utf8') })),
  wasm: readFileSync('node_modules/wasmoon/dist/glue.wasm'),
  bundle: Buffer.from(bundleJson({ engine: lock, modules: { ...made.modules, ...shimModules() } })),
  shim: Buffer.from(vimShim()),
};
```

In the page, with one selection for reading and writing:

```js
const select = { dir: plainDir, file: (path) => path.endsWith('.md') || path === '.rules.json' };

const { worker, ...engine } = await loadParts((id) => document.getElementById(id)?.textContent ?? null);
const client = new WorkerClient(startBlobWorker(worker, window));
await client.init({ ...engine, door: { module: 'rules.api', kind: 'rules.error', plugin: 'rules.nvim' } });

const folder = await readFolder(handle, select);
const baseline = await makeBaseline(folder);
await client.mount('/vault', folder.files);
const answer = await client.call('list', null, { vault: '/vault' });

// after a call that writes, before the next one
const { changes, files } = await client.pendingFiles();
const result = await writeBack({ root: handle, select, baseline, changes, files });
if (result.status === 'written') await client.accept(changes);
// any other answer: show it, read the folder again and mount it, so that the page shows what is on the disk
```

An app whose page writes refuses to write while `folder.skipped` is not empty: the engine did not see those files.
wasmoon stays an exact dependency of the app, and its licence (MIT) and the ones of `SHIM_NOTICES` belong in the notices
of the page.

To work on the kit and an app at once, point the app at the checkout for the time being
(`pnpm add link:../../appkit/web-kit`) and set the tag back before the commit.

## Checks

```
pnpm -C ui-kit install --frozen-lockfile      # once: wasmoon for the tests, TypeScript for the check
cd web-kit && pnpm test
cd web-kit && pnpm check
```

The tests of the Lua parts run in wasmoon 1.16.0 (MIT), an exact devDependency of ui-kit: a tool of the tests, in no
module and no dependency of the kit (`test/lua-vm.test.mjs` holds that). What the shim must answer is
`test/shim-parity.lua`, run in the VM and in Neovim; Neovim's answers are kept in `test/shim-parity.golden.txt`
(`node tools/shim-golden.mjs` asks the nvim on PATH again), and where that Neovim is on PATH the test asks it itself.
`node tools/shim-tables.mjs` prints the shim's tables of lower case and character classes from Neovim.

The tests are Node's own (`node --test`), with fakes for the window, the folders, IndexedDB (one fake origin with
databases by name) and the Playwright page. `test/types.test.mjs` checks that the declarations name what each module
exports. `pnpm check` type-checks the declarations against a consumer, `test/types/consumer.ts` (every module called
the way an app calls it, imported through the package's own `exports`, and a page shaped like Playwright's `Page` as
the kit's `PageLike`), with the TypeScript of ui-kit (`tsconfig.types.json`), so the kit itself installs nothing; CI
runs both in the job `web-kit`. The apps check their own calls too: tasks-desktop type-checks the calls of `pack` and
`e2e` it makes, and Playwright's real `Page` as `PageLike`, in `ui/web/appkit-web.types.ts` (`pnpm check`, through
`ui/tsconfig.kit.json`).
