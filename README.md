![appkit](assets/icons/appkit/png/appkit-128.png)

# appkit

The shared foundation of the local desktop hubs of
[tasks-desktop](https://github.com/WKDSteve/tasks-desktop), `rules-desktop` and the other apps of the
family: a web server on your own machine that serves an app's page and data to the browser, asks a
Neovim engine for the data, and never trusts anything that reaches it.

It was taken out of `tasks-desktop`, where it was written, so that every app gets the same guard
and the same tests. It knows no app: an app brings its names, its routes and its engine.

## Crates

| Crate | What it is |
|---|---|
| `appkit-core` | Building blocks without a server: the names of an app (`AppIdentity`), the data classes and who asks (`DataClass`, `Caller`), pairing and sessions, the one way to start a child process (`child`: no window, ends with the app, limits, logged), the console of a hub that is a window program (`console`: attach to the terminal it was started from, a window of its own for questions, errors in a message box when nobody reads stderr; see [docs/PROCESSES.md](docs/PROCESSES.md#a-hub-is-a-window-program)) and safe reads, replacing a file in one step (`fs::replace`: never a half file, never a lost one, rights before the first byte), `hub.json`, `control.secret`, and which apps of the family are installed and running (`family`, see [docs/FAMILY.md](docs/FAMILY.md)), and the reader's check of a `code-ref/1` (`code_ref`: `problems(bytes)`, `blocks(markdown)`, `task_problems(markdown)`, tested against the goldens of `schemas/code-ref/1`), and the answer to `--check-start` (`check_start`: the crate `appkit-check-start`, whose `answer` attaches a window program to the console of its caller first), and the command of an app in the terminal (`cli_entry`: its starters and the `PATH` of the user, with the environment it reads (`env`) and the registry under Windows (`winreg`); `appkit-hub` hands all three on under its own paths), and the browser arguments of a second window (`webview_args`, see [below](#a-second-window-of-the-shell)). |
| `appkit-hub` | The hub without the app: the guard (nine steps, in a fixed order), pairing, the page, `hello`, the list of vaults, the accept loop, the seam of the engine (one process per call, or a persistent host), the snapshot store, the file watcher, the full-text search, the event streams (count per session, the `text/event-stream` body), opening a file in Neovim, showing a folder and the folder dialog (`editor`), which hub runs and the lock that lets one start at a time through (`instance`), a repository of GitHub as the folder of an app (`github`: the account and repositories of `gh`, an address checked strictly, the clone that is there, a new clone that touches nothing, the sign-in of `gh` from the page; the hub never holds the token, see [SECURITY.md](SECURITY.md#a-repository-of-github)), the phones of an app on the PC (`phone`: the pairing link and its QR code, the list, levels and revoking), Web Push to paired devices (`push`, VAPID without a push account; the sending behind the feature `push-net`), the settings file, opening a recording in takt at a position (`takt`), the search for Neovim and the engine, installing, autostart and the first-start questions, and for hubs that start other programs: `launch` (argv only, stdio null, nothing inherited) and `browser` (opens only `http://127.0.0.1:<port>/…` for the ports an app names). |
| `appkit-mobile` | The phone side of a hub, for the shell of a phone app (Tauri): the three ways to the data (Tailscale Serve, an SSH tunnel, a vault cloned on the phone), the pairing link, pairing and the device login with a key the phone keeps, the check that the hub is the one paired with, every request with a time and a byte limit and only to the app's routes, the kept pairing and the kept copy of the answers, and a short secret of the page (a token) that rests sealed. See [docs/MOBILE.md](docs/MOBILE.md). |
| `appkit-keyring` | A secret per app and account in the keyring of the system (the Credential Manager on Windows, the login keychain on macOS, elsewhere "not supported"): `SecretKey::new(app, account)`, and `SecretStore` with `set` (stores or replaces), `get` (for use only: a `Secret` never shows itself and is wiped on drop), `delete` and `is_set` (for a page that says "set"). Errors are fixed sentences without the secret, the account or a host. `SystemStore` is the system's, `MemoryStore` the one for tests (`unavailable()` refuses every call). The calls block: an async caller runs them in `spawn_blocking`. See [SECURITY.md](SECURITY.md#secrets-of-an-app-in-the-keyring). |
| `tauri-plugin-appkit` (`mobile-plugin/`) | The Android side of a phone app (Tauri 2, Kotlin): device keys in the Keystore with the trigger key behind the biometrics, the QR code of a pairing, the folder of a cloned vault, UnifiedPush, the key that seals a secret of the page. Its own Cargo project; an app depends on it by the tag. See [docs/MOBILE.md](docs/MOBILE.md). |
| `appkit-testkit` | The security matrix every app's hub must pass, a second minimal app (`Demo`) that proves the guard knows no app, a fake engine to test without Neovim, and the check of a hub's release build that it is a window program (`window_program`). |
| `sheet-driver` | A program, not a library: drives the window of an app for a test sheet of testing.nvim the way a screen reader does (`testing-sheet-driver/1` on stdin and stdout, UI Automation on Windows). Only the process it is pointed at; a name that is not there or there twice never acts. A `wait` or `expect` may name a text by a part of it instead (`{ contains = "EOF while parsing" }`, a text element whose name holds that part), for a message whose wording holds paths of the run; none or two such texts are a red step, as with a name. A `wait` or `expect` with `window` reads in the one window of another program whose title has that part (Explorer, a browser; never the app's own), without sizing or acting in it; while such windows come and go, a `wait` keeps waiting. `press` puts one key into the app's own window (Playwright's names: `Space`, `Escape`, `ArrowLeft`, `F3`, one character, with `Shift+`, `Control+`, `Alt+`), as messages to that window, so it needs no focus and no other window gets it; a character comes from the key the window's keyboard layout has for it, and one without a key there (or a dead key) is a red step. A web page in the window (WebView2) takes its keys in a window of its own inside the app's, and a key goes there when there is one such page; with several the step is red. A key that ends the program is pressed all the same, and the steps after it say that the window is gone. `state` in a `wait` or `expect` is `on` or `off` for a toggle, `expanded` or `collapsed` for what folds (UI Automation ExpandCollapse), and `focus` is whether the keyboard's focus is on the element; `click` unfolds or folds an element that offers neither to invoke nor to select. The one thing it does to such a window is `close`: it asks that one window to close as its close button does (UI Automation `WindowPattern.Close`, no kill, no keys) and waits until it is gone; a window that stays (it asks something) is a red step. The command `scan` (after `open`, for `testing sheets scan`) reads the window's tree in the control view: per element its control type in English (`button`, `checkbox`, `text`), name, AutomationId and parent, and whether a step by that name finds exactly this element (asked as a step asks, then compared with the element). For a scan of a program that runs already, `windows` lists the windows a person could choose from (title, program, process, minimized or not; no tool windows, none the system hides) and `attach` takes one of them in place of `open`, neither sized nor focused, for a `scan` or for the steps of a sheet (`sheet` names it, as in `open`); a handle that belongs to another process by now is refused. With `pick_ms` a `scan` then lets the person point: the element under the pointer gets a frame, a click takes it, a right click or the time ends it (`picked`, `pick_end`). The click does not reach the program, and there is no hook: an all but invisible window of the driver lies over the other one while it lasts. The step `fill` puts a whole text into a field (UI Automation `ValuePattern.SetValue`, no keys, no focus; among elements of the same name, as a Win32 field shares its label's, the one that takes text), and `wait`/`expect` with `text` compare a field's whole text. |
| `appkit-scratch` | Test support of the kit's own crates only: `Scratch`, a folder in the temp dir that is removed when the test ends, also when it fails. CI fails when the tests leave anything in the temp dir. |
| `appkit-uninstall` | `<app> --uninstall` (Windows): the program removes the install it is part of in its own process, with a question in a window. It is what the Settings > Apps entry of an app runs, so removing an app starts no PowerShell and shows no console window. An app gives a `Product` (name, programs, files, shortcut, start with Windows, a step of its own) and calls `run`; the checks are those of the app's `uninstall.ps1`, which stays for the terminal. The running program cannot delete its own file: it moves it to `%TEMP%\<program>-removed-<pid>.exe` and leaves it there (accepted: no helper process, no shell; the next removal sweeps it). The calls of Windows are declared in the crate (no dependency), so an app that forbids `unsafe` can use it. |
| `appkit-install` | `<app> install` (Windows for the shortcut and the entry, the file part is portable): the counterpart of `appkit-uninstall`. It checks a release folder before anything is written, swaps the files in all-or-nothing (`.new` then `.old`), makes the Start menu and optional desktop shortcut through the shell and writes the Settings > Apps entry (the values of `uninstall-entry.ps1`, running `<program> --uninstall`); a step that fails takes back the steps before it. An app gives a `Product` and calls `install` with a `System` (`Native`, or a stand-in in a test). Rust 1.90 like `appkit-uninstall`. The three tests that touch HKCU and the shell are `#[ignore]`d: run them by hand with `cargo test -p appkit-install -- --ignored`. |
| `appkit-cli-entry` | The command of an app in the terminal: `cli_entry` writes a small starter (`<app>.cmd` and a shell script) into the `bin` of the family folder and puts that folder on the `PATH` of the user once; `uninstall` takes the starter back, and the folder and its `PATH` entry with the last one. With it the pieces it stands on: `env`, `fs` (a file replaced in one step), `winreg` and `family_dir`. A test gives an `Env` and a `UserPath` of its own and never writes the registry. Rust 1.90 like `appkit-uninstall`, so takt takes it too; an app on `appkit-core` takes the modules as `appkit_core::cli_entry`, `env`, `fs`, `winreg` and `family`. |
| `appkit-check-start` | `<app> --check-start`: would the app start, without a window and without the work of its engine (its configuration reads, its embedded assets are there, its engine and the WebView2 runtime are found); one line `appkit-check-start/1` (`schemas/appkit-check-start/1`), exit 0, 1 or 2. Rust 1.90 like `appkit-uninstall`, so takt takes it too; an app on `appkit-core` takes it as `appkit_core::check_start`. |
| `appkit-embed` | For the build script of an app with a page: `Pages::new("../../ui").folder(Folder::new("dist")).write()` puts the built page into the program as a table of names (`Folder::phone` the installable page under `/m/`, `gzip` versions made at the build, `required_by` for releases) and tells cargo what to watch; `program_icon` the icon. The hub reads the table with `appkit_hub::embedded_pages!()` |
| `ui-kit` (`appkit-ui`) | The browser side, Svelte 5 and TypeScript source: the design tokens and base rules, the menu bar, the multi-select, the info button, the markdown reader, the hint popup, the event-stream reader, the pairing code, the hidden-character guard, and for a phone app the bridge to its shell (`ipcFetch`) and the queue of its writes. See [ui-kit/README.md](ui-kit/README.md). |
| `web-kit` (`appkit-web`) | The parts of an app's web variant (one HTML file opened from disk, no server) that know no app: packing the page into one file with the parts and the policy the app names, and the check that its shell loads nothing; the folder the page works in (picker, folder input, the folders used before in an IndexedDB of the app's own name), the look at the folder, the cache kept per folder, the engine of a plugin in a Lua VM in the page (the bundle of its sources, the vim shim, the VM), and the browser-test watch on requests and policy violations. Plain JavaScript with types. See [web-kit/README.md](web-kit/README.md). |
| `release-kit` | How an app is published: GitHub Actions for the rolling build `latest` and the release drafts, and the install scripts (`install.ps1`, `install.sh`) every release carries, stamped with its channel. Any native app can use it, also one without the crates. See [release-kit/README.md](release-kit/README.md). |
| `ci-kit` | The part of the CI every native app needs the same way: the `plan` job (a job whose paths did not change takes the green result of an earlier run), the Neovim of `tools/nvim.lock`, the lock-age cache and the guard of the workflow shape; pinned like `release-kit`. See [ci-kit/README.md](ci-kit/README.md). |

## What goes where

An app and its web variant are one app with two builds, not two apps:

| What | Where |
|---|---|
| The page of an app, the same for the hub and the web variant | its `*-desktop` repo, one source with two entry points (for tasks: `ui/src/main.ts` for the hub, `ui/src/main.web.ts` for the web variant) |
| The built web variant | its `*-web` repo, release files only, no source. The page is one self-contained file that works on its own: download it, open it in the browser, pick the folder. |
| Something a **second** app needs | here, in `ui-kit` or a crate |

There is no shared repo per app family (such as `tasks-shared`): it would have one user, the app
that already holds the code, and add a third chain of tags between the app and the kit. Code moves
here when a second app needs it, not ahead of time.

## Using it

There are no releases on crates.io. An app depends on a tag:

```toml
[dependencies]
appkit-hub = { git = "https://github.com/WKDSteve/appkit", tag = "v0.1.0" }

[dev-dependencies]
appkit-testkit = { git = "https://github.com/WKDSteve/appkit", tag = "v0.1.0" }
```

The page of an app takes the same tag, by its folder (`pnpm-lock.yaml` pins the commit):

```
pnpm add "git+https://github.com/WKDSteve/appkit.git#vX.Y.Z&path:ui-kit"
```

A web variant takes `appkit-web` the same way, by the same tag:

```
pnpm add "git+https://github.com/WKDSteve/appkit.git#vX.Y.Z&path:web-kit"
```

`Cargo.lock` then pins the commit of the tag. To work on the kit and an app at once, point the app at
a local checkout in a `.cargo/config.toml` that is not committed:

```toml
[patch."https://github.com/WKDSteve/appkit"]
appkit-core = { path = "../appkit/crates/appkit-core" }
appkit-hub = { path = "../appkit/crates/appkit-hub" }
appkit-testkit = { path = "../appkit/crates/appkit-testkit" }
```

An app runs the security matrix for its own hub:

```rust
mod my_app {
    appkit_testkit::security_matrix!(my_app_testkit::MyApp);
}
```

Its `Subject` says what the app turned on beyond the defaults, and the matrix holds the hub to exactly that:
`page_may_capture()` returns `true` when the hub calls `GuardRules::with_page_capture` (default `false`), `page_may_play()` when it
calls `GuardRules::with_page_playback` (default `false`), `installable_may_play()` the same for
`GuardRules::with_installable_playback` (default `false`), and
`tailnet_name()` names the name of `GuardRules::with_tailnet_name` (default `None`).

## A hub without a vault

An app that holds no data and runs no engine (the central hub that only lists and starts other
apps) needs no vault and no Neovim. It builds its hub from `appkit-hub::serve` with

- a `Runtime` that keeps only a `HubStatus` (`engine_ready: false`, no capabilities); `stop` does nothing,
- `vaults: None` in `ServeParts` and a `build` that is never called,
- the routes it brings itself, and `Pages` for its page,

and it does not call `setup::run`: the first-start questions are about a vault. `Demo` in
`appkit-testkit` is exactly this app, and `tests/no_vault.rs` runs it. No change of `Core` was
needed, a Dummy-runtime is the supported way.

An app that does need setup says so in `hello`: `Runtime::setup_required()` returns a short code
(`no_vault`), and `hello` carries `setup_required` (bool) and `setup_reason` (code or `null`). A
program that lists apps shows "setup needed" instead of a page that cannot work.

`hello` also carries `build`: the short commit id of a rolling build (`ServeParts::build_id`), or `null` for a release or
a build that does not know it. Only 1 to 40 ASCII letters and digits are reported, so a program that lists apps
(the hub) can compare it with the title of the rolling release (`Rolling build (<sha7>)`).

## Where the hub looks for the engine

The checkout of an app's Neovim engine (`rules.nvim`, `tasks.nvim`) is looked for in this order, and the
first value that is set decides:

1. `engine_dir` in the settings file of the app,
2. the environment variable the app names (`RULES_ENGINE_DIR`),
3. `$REPOS_DIR/<name>`, the folder of that checkout below the folder that holds all your checkouts.

A value that is set but wrong is an error that names it; there is no quiet fall back to the next place.
`REPOS_DIR` is optional: without it and without the other two, the setup page says that nothing was
found and lists the three places that were tried. The shared library (`lib.nvim`) is found the same way,
and also as a sibling of the engine checkout.

```text
RULES_ENGINE_DIR=D:\code\rules.nvim    # explicit
REPOS_DIR=D:\code                       # finds D:\code\rules.nvim and D:\code\lib.nvim
```

## Starting programs and opening pages

An app starts a process for its own work through `appkit_core::child` and never by hand: the
child has no console window, is tied to the app (a job object on Windows; a process group
elsewhere, on Linux with the parent-death signal) so that it ends with the app, gets its
arguments as an argv, runs under its own name, and its start is in the log. `child::run` is a
call with a time limit and a size limit, `child::run_lines` one whose lines are handed over
while it runs, `child::spawn` a child that stays. A program that is not the app's (another
app, an editor) is started through `launch::spawn`, visibly, and outlives the hub.
`tools/check-process-starts.py` fails on a start written by hand. See
[docs/PROCESSES.md](docs/PROCESSES.md) for which way applies when.

`launch::spawn(program, args, &LaunchOpts { cwd, window })` starts a program of somebody else:
the program is an absolute path to a file, the arguments an argv (never a shell string), stdin,
stdout and stderr are the null device, the standard handles of this process are made not
inheritable first (otherwise the child holds a pipe or log of its parent open), and the working
folder and the kind of window are always named. It never hides a window (`CREATE_NO_WINDOW`,
`DETACHED_PROCESS`). `launch::spawn_with(.., &[(name, value)])` sets variables for the child on
top of the inherited environment (names of upper case letters, digits and `_`).
`launch::spawn_env(.., &Environment::Only(list))` names the whole environment of the child instead (or
`Environment::Inherited { set, remove }`): a hub that rebuilds the variables of the user from the registry
(`winreg::values`) hands an app what Explorer would after a `setx`, not what the hub inherited at its own start.
`browser::open(url, ports)` opens a link in the default browser only when
it is `http://127.0.0.1:<port>/…` with a port from the list and plain characters after it.
`browser::open_index_html(folder, "docs/map/index.html", node)` is the one other page it opens: the
file named `index.html` below a folder the caller has checked as a repository (plain names only, no
`..`, drive, share or backslash; the file and what it resolves to must lie in the folder, a link out
of it is refused). The `file:` link is built from that file; `node` only becomes the fragment
`#tab=tree&id=<encoded, at most 128 bytes>`. `browser::index_html_available` asks the same checks
without opening. Never opened on the work machine (`NVIM_MACHINE_ROLE=workstation`): the app hides
its button there. See [docs/PROCESSES.md](docs/PROCESSES.md).
`FileOpener::open_pdf(file, roots, page, viewer)` opens a PDF below a folder the person entered (`..` and links
resolved, `.pdf` only, nothing without such a folder) in the viewer of the system, or in SumatraPDF at a page where it
is installed (`has_viewer`); the answer says which viewer it was and whether it was told the page.

### A second window of the shell

WebView2 refuses a second webview on the same user data folder when its browser arguments differ from the first one's
(`0x8007139F`). A shell with a second window of its own asks `webview_args::WebviewArgs::for_window(folder, wanted)` for
every window and hands the answer to `additional_browser_args`: the first window on a folder gets what it wanted, every
later one the same. It makes that window on `RunEvent::Ready`, not in `setup`. Windows the page opens need nothing. First
met in the capture window of tasks-desktop (`docs/SHELL.md` there).

### A recording in takt

`takt::available(env)` says whether the installed takt can open a recording: `takt-player.exe` and `libmpv-2.dll`, both
in `%LOCALAPPDATA%\takt\bin` (Windows only; elsewhere the answer is no). `takt::open(file, roots, at_ms, env)` opens a
video below one of the folders the app gives (`..` and links resolved, on this machine only) in takt at `at_ms` whole
milliseconds, in the takt window that is open or in a new one; the contract is `docs/AUFRUF.md` of takt.

## The program around a hub

`appkit_hub::program` is the program from its arguments to its exit code: the common commands (`start`, `stop`, `restart`,
`status`, `open`, `link`, `logs`, `paths`, `completions`, `version`, `help`), the text of the help, the message when something
fails (stderr, or a box when nobody reads it). An app implements `Program` with what is its own and calls `run_main`:

```rust
const WORDS: Words = Words { identity: &IDENTITY, own: &[("serve", "  rules-desktop serve [--port <n>] ...\n")], also: &[], after: "\nExit codes ..." };

impl Program for Rules {
    fn app(&self) -> &Background<'static> { &APP }
    fn words(&self) -> Words { WORDS }
    fn version_line(&self) -> String { rules_hub::version_line() }
    fn link(&self) -> Step<'_, Result<String, String>> { Box::pin(app::open()) }
    fn own<'a>(&'a self, args: &'a [String]) -> Step<'a, Result<i32, Failed>> { Box::pin(run_own(args)) }
    // with defaults: start, stop, open_page, click, started_quietly, is_place, ...
}
```

`appkit_hub::frame` has the parts below it, for `serve` and the own commands: the port to try first (`wanted_port`), the end of
a hub (`wait_for_stop`, `left_alone`: settings that cannot be read are no reason to go), a request to the hub that runs with
the control secret (`control`, `pairing`: the secret goes only to the process that says it is the hub of `hub.json`), its own
link and nothing else to the browser (`own_link`, `launch`), and `open_or_stop` (a hub started for a page that does not open
is stopped again).

## The page in the program

The built page of an app is part of its program, and **a request never opens a path on the disk**: it is answered from a table
of names or not at all. The build script writes the table (`appkit-embed`), the hub reads it:

```toml
[build-dependencies]
appkit-embed = { git = "https://github.com/WKDSteve/appkit", tag = "vX.Y.Z" }   # features = ["gzip"] for a phone page
```

```rust
// build.rs
appkit_embed::Pages::new("../../ui").folder(appkit_embed::Folder::new("dist")).write();
appkit_embed::program_icon("../../assets/tasks-desktop.res");

// the hub: `ui` of `ServeParts`
let ui = appkit_hub::embedded_pages!();                 // a program built without the page: the placeholder of the kit
let ui = appkit_hub::pages::UiFiles::load(&folder)?;    // for development: a folder, read once at the start
```

In the table are `index.html` and the files directly in `assets/` (for a phone page also its manifest, its worker and `icons/`),
with a plain name (letters, digits, `.`, `_`, `-`, not hidden), a type a page has a use for, and at most 4 MiB each.

## A file from the page

`appkit_hub::upload` takes a file the page sends (a button, a drop, a picture from the clipboard): the body is the file as it
is, streamed to a folder of the hub under a name of its own, and gone again when the engine has copied it. An app says what it
takes; the checks are the same everywhere (`crates/appkit-hub/src/upload.rs` has their order):

```rust
const TYPES: Types = Types {
    kinds: &[Kind { name: "image", endings: upload::IMAGES }, Kind { name: "video", endings: upload::VIDEOS }],
    plain: &[upload::DOCUMENTS, upload::IMAGES, upload::VIDEOS],   // the page names no kind
};
static ROOM: Room = Room::new();                                  // all files on their way: two of the largest size

let kind = TYPES.kind(asked)?;                                    // another word would name a folder
let name = upload::name(&headers, &TYPES, kind)?;                 // X-Upload-Name, cleaned; the ending is on the list
let size = upload::size(&headers, max)?;                          // 413 before a byte is read
// ... may this caller write there, does the engine take the name: before the transfer
let file = upload::receive(&dir, &ROOM, &name, size, max, body).await?;   // limit, room, disk, first bytes
// the engine copies `file.file_name()` out of `dir`; the file is removed when `file` goes
```

The route is named to the guard (`GuardRules::with_upload_path`) and has `DefaultBodyLimit::disable()`; `upload::sweep(&dir)`
at the start of the hub removes what a killed one left.

## What happens on the machine of the hub

An editor that opens, a folder dialog, a path of the disk: at the PC that is the point, on a server nobody sees it. An app
names each of these once, with all its routes:

```rust
let rules = GuardRules::new(IDENTITY.route("hello"), [])
    .with_local_action("editor", [IDENTITY.route("open")])
    .with_local_action("folder_dialog", [IDENTITY.route("pick_folder")]);
let rules = if is_server(&env) { rules.without_local_actions() } else { rules };
```

`hello` then says `"local_actions": ["editor", "folder_dialog"]`, or `[]` on the server, where the guard refuses those
routes with `403 local_action_off`. The page asks `offersLocal(hello, 'editor')` (`appkit-ui`) and leaves the button out;
an older hub does not say, and counts as one that does it all.

A new local action, step by step: the route; its line in the list above; the button behind `offersLocal`; a test of the
page with the action and without it. `GuardRules::local_action_of(path)` is for a test of the app that goes over its
routes and turns red for one that starts a program and is not in the list;
`appkit_testkit::security::a_hub_without_local_actions_refuses_their_routes` checks the refusal at a running hub.

## The pool of machines

`pool::Pool` is the pool of machines of testing.nvim, the same for every app: which computers take runs, whether they are
awake, how many places are free and what runs on them. The app says how the engine is found (`FindEngine` gives the program
with its whole environment, or none) and puts `Pool::respond(query, caller)` behind a route of its own at `Level::Read`; the
kit starts `testing machines --json`, passes on the fields of `testing-machines/1` and nothing else, and starts nothing on a
machine. That environment carries what the engine finds its files by, as the shell of the person has it: `HOME` or
`USERPROFILE`, `XDG_CONFIG_HOME`, `XDG_STATE_HOME` (the queue of this computer: without it the engine reads another one and
calls a busy computer free) and the `TESTING_*` variables. The engine runs in the home folder of the person, without one
in the folder of its program, never in the temp folder. A number the engine does not say is missing, never guessed.

Every new read starts the engine and connects to each machine of the list. So an open page comes back after a minute
(`again`), a reload or a second window within 15 seconds gets the kept answer, and that there is no engine or one too old
is kept for 10 minutes; `?refresh=1` asks at once, unless the last read is younger than 5 seconds. A list the engine cannot
read is `failed`, not `empty`; where the engine says what it could not read (`unread`: the list as a whole or some
entries), the answer says it too and the panel names it. With the machines come the commits that wait to land
(`landings`, from `testing ci train status --json`): the state of each, what it waits for and since when; an engine without
that list gives none, and the panel then shows nothing of it. `id` and `label` go to every page and phone as the person wrote them in that list. A phone
gets no name of a repository, no commit and no capabilities, whatever level it has: of a run it gets its kind (`ci commit`, `land`;
`busy` for one the kit does not know), since when it runs, and the verdicts; of a commit that waits its state, its risk and since when. An app need not cut that itself. Each app that is open asks for itself, so two of them differ by a
minute at most; hub-desktop is not needed. The page draws it with `PoolPanel.svelte` of `ui-kit`.

## A hub in the background ends itself

`background::start` puts `serve` in the background, without a window. Such a hub must not stay
behind when nobody uses it (an install that was cancelled, a tab closed days ago), so the kit
gives the app what it needs to end it. `start` waits 20 seconds for the hub to come up (`<APP>_START_SECS`: another
time, for the tests of an app on a machine under load); a hub that ends with a failure before that is reported at
once, with the last line it wrote to `hub.log`.

What the kit gives the app to end such a hub:

- `RunningServer::presence()` counts who is here: a connection counts from the request on which
  the guard accepted a session until it ends, or until the device of that session is revoked. `hello`,
  the page shell, the control secret and a refused request are nobody.
- `background::left_alone(&APP, &env, &presence, stay)` resolves when the hub was put in the
  background by `start` (it sets `<APP>_DETACHED` for it), nobody has been here for ten minutes
  (`<APP>_ALONE_SECS`: another time) and `stay` says no. It never resolves for a hub in a
  terminal. The app waits for it beside Ctrl-C and shuts down the same way. The mark is the hub's
  own: from then on no program the hub starts inherits it (`child::withhold_from_children`), so a
  hub that a person runs in a terminal the hub opened is not taken for one in the background.
- `background::has_order(&APP, &env, keep_running, server.paired_devices())` is the usual
  `stay`: `keep_running` of `config.json` (a key of every hub), a paired device, the start
  with the login, or `<APP>_STAY` from the starter (hub-desktop sets it for the hubs it starts
  with itself; `start` passes it on).

## The start with the login is one state

Whether an app starts with the login is read and switched by the app (`<program> autostart
on|off|status`, `background::autostart`, and the switch of its page) and by hub-desktop (the
switch of its tile) through the same functions, `loginstate::state`, `is_on` and `set`. The state
is the app's own login entry (Windows: a link `<app>.lnk` in the Startup folder of the user; a value in the `Run`
key that an earlier version wrote still counts and goes with the next switch), or, for an app hub-desktop takes over (`loginstate::TAKEN_OVER`:
tasks, rules, testing), its id in `start_with_hub` of hub-desktop's `config.json` while hub-desktop
itself starts with the login. On goes into that list while hub-desktop starts with the login and
into the own entry otherwise; off takes it out of both. Nothing keeps a copy, so a change on one
side is what the other side shows. The tests pass a fake `LoginEntries` and their own
`HUB_DESKTOP_CONFIG_DIR`, never the login of the machine.
- `background::started_now(text)` tells a start that started a hub from one that found it
  running: who started a hub for a page stops it again when the page cannot be opened. `start`
  says it started the hub only when the hub that answers is the process it started (the process of
  `hub.json`); a hub that a start at the same time put up is another's and is never stopped by it.

`install --autostart` takes its login entry back when a later step fails, and `uninstall` also
removes the `start-hub.vbs` an old version left in the config folder.

`install` also makes the app a command named after it (`tasks-desktop status` in any new terminal): a
starter in the family folder's `bin`, which goes on the `PATH` of the user once (`cli_entry`, see
[docs/FAMILY.md](docs/FAMILY.md#the-command-in-the-terminal-the-starters-in-familybin)); `uninstall`
takes it away, and the folder and its `PATH` entry with the last starter.

The commands every hub app shares come from `cli`: `parse` reads them (`start [--open]`, `stop`/`quit`,
`restart`, `status [--json]`, `open`, `link`, `logs [-f] [-n N]`, `paths`, `version`, `help [<command>]`)
and leaves the app's own words to it; `status`, `logs` and `paths` are done there, `usage_lines` and `help`
give the texts. Exit codes: 0 done, 1 failed (`status`: not running), 2 wrong arguments.

`completions powershell|bash` (`Verb::Completions`) prints the script for tab completion; an app answers it with
`cli::completions_script(shell, &[<command>, <binary>], OWN_COMMANDS)` (the names the shell finds the app by, and the
app's own words). It names no path, only commands. Put it in the profile once:

```powershell
# PowerShell: add to $PROFILE
tasks-desktop completions powershell | Out-String | Invoke-Expression
```

```bash
# bash: add to ~/.bashrc
source <(tasks-desktop completions bash)
```

## Ports

The default ports of the apps that run side by side are listed in
[`appkit-testkit/src/ports.rs`](crates/appkit-testkit/src/ports.rs); `tests/ports.rs` fails when
two share one. Free: 17612–17614, 17621–17649.

## Checks

```
cargo fmt --all --check
cargo clippy --workspace --all-targets --all-features --locked -- -D warnings
cargo test --workspace --all-features --locked
cargo deny check
cargo audit
python3 tools/check-lock-age.py --min-days 7
python3 tools/check-process-starts.py
python3 -m unittest discover -s release-kit -p "test_*.py"
python3 -m unittest discover -s ci-kit -p "test_*.py"
pnpm -C ui-kit install --frozen-lockfile && pnpm -C ui-kit check && pnpm -C ui-kit test
pnpm -C web-kit test
```

The CI runs all of them on Windows and `cargo clippy` and `cargo test` also on macOS and Linux. See [SECURITY.md](SECURITY.md) for what the hub protects
against and [docs/RELEASING.md](docs/RELEASING.md) for how a version is made.

Comments and docs name the maintainer's design notes ("concept 5.5", "concept 13.14"); those notes
are not public, the code and its tests are the reference.

## License

MIT, see [LICENSE](LICENSE).

<!-- connections:begin (written by the app-icons tool of the workshop; change integrations.json there, not this block) -->
## Connections

![appkit: what it uses and what uses it](assets/graphs/appkit.png)

**Used by**

- [docmap-desktop](https://github.com/WKDSteve/docmap-desktop): The web form of docmap-desktop is assembled and checked with the page kit `appkit-web` (`pack`, `e2e`). ([picture](assets/graphs/pair/docmap-desktop--appkit.png))
- [hub-desktop](https://github.com/WKDSteve/hub-desktop): hub-desktop is built on appkit: guard, pairing and install (`appkit-core`, `appkit-hub`) and the page kit (`appkit-ui`, `appkit-web`). ([picture](assets/graphs/pair/hub-desktop--appkit.png))
- [pult](https://github.com/WKDSteve/pult): The hub of pult is built on appkit: guard, pairing and install (`appkit-core`, `appkit-hub`). ([picture](assets/graphs/pair/pult--appkit.png))
- [rules-desktop](https://github.com/WKDSteve/rules-desktop): rules-desktop is built on appkit: guard, pairing and install (`appkit-core`, `appkit-hub`) and the page kit (`appkit-ui`). ([picture](assets/graphs/pair/rules-desktop--appkit.png))
- [streamtap](https://github.com/WKDSteve/streamtap): The sink of streamtap pairs phones over the tailnet with the one-time code of `appkit-core` and keeps them in the device list of `appkit-hub`. ([picture](assets/graphs/pair/streamtap--appkit.png))
- [tasks-desktop](https://github.com/WKDSteve/tasks-desktop): tasks-desktop is built on appkit: guard, pairing and install (`appkit-core`, `appkit-hub`), the page kit (`appkit-ui`, `appkit-web`) and the phone side (`appkit-mobile`). ([picture](assets/graphs/pair/tasks-desktop--appkit.png))
- [tasks-mobile](https://github.com/WKDSteve/tasks-mobile): The phone page of tasks-mobile uses the page kit of appkit (`appkit-ui`): its tokens, the hub client and the pairing code. ([picture](assets/graphs/pair/tasks-mobile--appkit.png))
- [tasks.nvim](https://github.com/WKDSteve/tasks.nvim): `tasks intent` takes a `wkd-intent/1` (its schema lives in appkit) and checks it as untrusted input before it creates or shows a task. The schema `code-ref/1` (`schemas/code-ref/1`) is the shared pointer to a range of code, which a task holds in a fenced `code-ref` block. ([picture](assets/graphs/pair/tasks.nvim--appkit.png))
- [testing-desktop](https://github.com/WKDSteve/testing-desktop): testing-desktop is built on appkit: guard, pairing and install (`appkit-core`, `appkit-hub`) and the page kit (`appkit-ui`, `appkit-web`). ([picture](assets/graphs/pair/testing-desktop--appkit.png))
- [testing.nvim](https://github.com/WKDSteve/testing.nvim): The desktop steps of a test sheet go to `sheet-driver` of appkit, which drives the window of a program by accessible name (`testing-sheet-driver/1`). ([picture](assets/graphs/pair/testing.nvim--appkit.png))
<!-- connections:end -->
