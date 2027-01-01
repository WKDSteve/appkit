#!/usr/bin/env python3
"""Move the apps that use appkit to one tag of appkit, in one command.

    python tools/bump-apps.py v0.23.2                       all nine apps, files edited, lock files refreshed, pins checked
    python tools/bump-apps.py v0.23.2 --apps ai-desktop     only these (comma separated)
    python tools/bump-apps.py v0.23.2 --dry-run             say what would change, change nothing
    python tools/bump-apps.py v0.23.2 --commit              also commit each app (never pushes)
    python tools/bump-apps.py v0.23.2 --hold-back           a crate the bump made too young goes back to appkit's version
    python tools/bump-apps.py v0.23.2 --worktree            bump and commit each app in a worktree of its HEAD (see below)
    python tools/bump-apps.py v0.23.2 --allow-downgrade     also an app that already pins a newer tag (see below)
    python tools/bump-apps.py v0.23.2 --apps pult --app-dir <worktree>   the one app in a folder of any name
    python tools/bump-apps.py v0.23.2 --no-tests            skip the app's unit tests (pnpm test) after the bump

A bump never lowers a pin: an app whose clone, or whose upstream after a fetch (origin/main without one), already
pins a newer tag than the one asked for is skipped and counts as not done, also in a --dry-run ("would lower").
Another session may have moved it on, and the app's code may use what only the newer tag has. --allow-downgrade
lowers it on purpose.

Why a script: an app pins appkit in several places that must agree (and its own check fails when they do
not), and doing it by hand is what makes a small appkit fix cost an afternoon.

  kit (ai-desktop)                        the `uses: WKDSteve/appkit/release-kit/...@<sha> # vX.Y.Z` lines of the
                                          workflows and tools/release-kit.pin; and the tag of appkit-ui in
                                          ui/package.json and e2e/package.json, where the app has them: `pnpm install`
                                          rewrites their lock files, `pnpm build` (in ui) makes dashboard/, which is
                                          checked in, anew, and it goes into the commit
  core (docmap-desktop)                   the same, and the tag of appkit-core in src-tauri/Cargo.toml and of
                                          appkit-web in web/package.json; then `cargo update -p appkit-core` (in
                                          src-tauri) and `pnpm install` (in web) rewrite the lock files; both checks
                                          of the app run (check-appkit-pin.py, check-release-kit-pin.py, which holds
                                          all these pins to one tag). The tag it holds is the one of appkit-core.
  full (tasks-desktop, rules-desktop, testing-desktop, hub-desktop)
                                          the same, and the tag in Cargo.toml and ui/package.json (appkit-ui and appkit-web); then
                                          `cargo update -p appkit-hub` and `pnpm install` rewrite the lock files
  cargo (pult)                            the workflows and the tag in Cargo.toml, no page and no release-kit.pin;
                                          `cargo update -p appkit-hub` rewrites Cargo.lock
  workflows (takt, streamtap)             the workflows and the tags of the crates of appkit its Cargo.toml files pin
                                          (takt: apps/takt-player, streamtap: desktop/crates/*; found by search, the
                                          folders target/ and node_modules/ left out), no page, no release-kit.pin;
                                          then `cargo update -p <each crate of appkit>` in the folder of the nearest
                                          Cargo.lock (takt: the root, streamtap: desktop/), and every crate of appkit
                                          in that lock must carry the tag after it. The tag the app holds is the one
                                          its rolling.yml names for the release-kit

A tag that docs/RELEASING.md lists as wrong ("an app never takes it") is refused, also in a --dry-run, and no option
takes it: that list is the only one, and this script reads it there (this checkout and origin/main).

The tag must exist in this clone AND on origin, and name the same commit in both: a pin to a commit that GitHub
does not know turns every build red. An app whose files to edit have uncommitted changes of their own is
skipped (another session's work is never swept into a bump commit). When done, each app's own pin check runs
(tools/check-appkit-pin.py or tools/check-release-kit-pin.py; a workflows app its check-release-kit-copy.py, in
tools/ or scripts/, against this clone: its copies of the kit's files and its release-kit pins must agree with the
tag); the exit code is 1 when one of them fails.
A full app that has tools/check-lock-age.py runs it after the lock refresh (`--min-days`, default 7, as its CI): a
`cargo update -p appkit-hub` can pull a dependency of the kit in at a version that is days old, and the app's CI
would turn red on it. Such a crate is named and the app is not done (nothing committed). With `--hold-back` it is
put back with `cargo update -p <name>@<version> --precise <v>` to the version appkit's own Cargo.lock holds (which
passed the same gate here), and the check runs again; a crate appkit does not hold, or holds only at the same
version, stays a failure. The check asks crates.io; `--no-lock` skips it with the refresh.
A bump moves the kit only. Each Cargo.lock is compared before and after the refresh: `cargo update -p` also frees the
edges of other crates whose range spans several 0.x lines (windows-sys under tempfile, rustix, errno), and neither
the tag check nor the lock-age gate sees them. Every edge it moved in a package outside appkit that is in both locks
at the same version is named, and the app is not done (nothing committed); with `--allow-lock-drift` it is taken and
named in the body of the bump commit.

--worktree (implies --commit): the bump of each app is made in a throw-away git worktree of the app's HEAD, never in
the clone. Uncommitted work of another session then neither skips the app nor slips into the lock files (`cargo
update` resolves the whole workspace, so a dependency added to a member's Cargo.toml and not yet committed would land
in the bump's Cargo.lock; pnpm runs with --lockfile-only there). The commit is moved into the clone's branch as a
fast-forward; when the clone's own uncommitted changes touch the same files, or its branch moved meanwhile, the commit
stays on the branch bump/appkit-<tag> and the app counts as not done (merge it once that work is committed).
A branch with an upstream is compared with it after a fetch: only behind and the clone clean, it is fast-forwarded
first; behind with uncommitted changes, or diverged, the bump is built on the upstream's tip and stays on
bump/appkit-<tag> (with the push that brings it onto the branch).

A job whose step `release-kit/publish` attests (the default since v0.48) needs `id-token: write` and
`attestations: write` in its permissions (or the workflow's, when the job has none): without them every rolling and
release run fails, and nothing in the app's CI notices. Such a job is a problem: the app is skipped, nothing written,
until its workflow grants them (or the step says `attest: false`).

What a tag asks of an app beyond its pins (a change in the app's own code) is in BY_HAND: the bump prints it for
each app whose pin is older than that tag ("by hand, not part of the bump commit"), and the app does it in a commit
of its own.

For work on appkit and an app at the same time, do not bump: use a `[patch]` in an uncommitted
.cargo/config.toml (see the CLAUDE.md of tasks-desktop).

Not touched on purpose: the separate pin of the design tokens of docmap-desktop (tools/appkit-ui.pin, a checked-in
copy of a file of appkit-ui at its own tag, moved by hand with tools/check-appkit-tokens.py).
"""

from __future__ import annotations

import argparse
import contextlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

APPS = {
    "ai-desktop": "kit",
    "docmap-desktop": "core",
    "tasks-desktop": "full",
    "rules-desktop": "full",
    "testing-desktop": "full",
    "hub-desktop": "full",
    "pult": "cargo",
    "takt": "workflows",
    "streamtap": "workflows",
}

TAG = re.compile(r"^v\d+\.\d+\.\d+$")
USES = re.compile(r"(uses:\s*WKDSteve/appkit/(?:release|ci)-kit/[A-Za-z0-9_./-]+@)[0-9a-f]{40}([ \t]*#[ \t]*)v\d+\.\d+\.\d+")
# (?=[ \t]*\r?$): the line may end in CRLF, and the end of the line is not part of what is replaced
PIN_TAG = re.compile(r"^(tag\s*=\s*)v\d+\.\d+\.\d+(?=[ \t]*\r?$)", re.M)
PIN_COMMIT = re.compile(r"^(commit\s*=\s*)[0-9a-f]{40}(?=[ \t]*\r?$)", re.M)
CARGO = re.compile(r'(git\s*=\s*"https://github\.com/WKDSteve/appkit",\s*tag\s*=\s*")v\d+\.\d+\.\d+(")')
# every package of the page the app takes from a folder of appkit: appkit-ui (ui-kit) and appkit-web (web-kit)
# one line of check-lock-age.py: "  too young: ctutils 0.4.8 (5.9 days)"
YOUNG = re.compile(r"^\s*too young: (\S+) (\S+) \(", re.M)
APPKIT = Path(__file__).resolve().parent.parent
# the tag of appkit an app's Cargo.toml (full, cargo) or tools/release-kit.pin (kit) holds now
CARGO_TAG = re.compile(r'git\s*=\s*"https://github\.com/WKDSteve/appkit",\s*tag\s*=\s*"(v\d+\.\d+\.\d+)"')
PIN_TAG_VALUE = re.compile(r"^tag\s*=\s*(v\d+\.\d+\.\d+)[ \t]*\r?$", re.M)
# ... or, for a workflows app, the tag of the release-kit its rolling.yml takes
RELEASE_KIT_TAG = re.compile(r"uses:\s*WKDSteve/appkit/release-kit/[A-Za-z0-9_./-]+@[0-9a-f]{40}[ \t]*#[ \t]*(v\d+\.\d+\.\d+)")
# the check of a workflows app: its copies of the kit's files and its release-kit pins (a copy lives in each app)
COPY_CHECKS = (Path("tools") / "check-release-kit-copy.py", Path("scripts") / "check-release-kit-copy.py")

# What a bump cannot do and the app does by hand, from the tag that asks for it on: (tag, modes, text). Printed for
# an app whose pin is older than the tag and whose mode is listed, also with --dry-run, so the bump commit is not
# taken for the whole change.
BY_HAND = [
    ("v0.56.0", ("full",),
     "the hub is a window program (docs/PROCESSES.md of appkit, 'A hub is a window program'): "
     '#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")] in main.rs of the hub; first in main '
     "appkit_core::console::attach_parent() and console::report_panics(<binary>); errors through "
     "console::report(<binary>, message); wait for Enter only when attach_parent() is Console::Own; a test of the "
     "release build with appkit_testkit::window_program run by `cargo test --release` in CI; scripts that start "
     "the hub and need its exit code or output wait for it: Start-Process -Wait -NoNewWindow -PassThru, or pipe the "
     "call ($x = (& $exe --version | Out-String); a bare $x = (& $exe ...) does not wait and leaves $LASTEXITCODE "
     "unset); take v0.56.1 or newer, whose install.ps1 waits"),
    ("v0.64.0", ("full", "kit", "cargo", "core"),
     "where the app starts children through appkit_core::child (a hub, an engine host): "
     "appkit_core::child::watcher_main() as the very first call of main, before the runtime (on Linux and macOS the "
     "watcher of a child's process group is the app's own program started with --appkit-child-watcher; without the "
     "call Linux forks a copy of the app as the watcher and macOS has none; docs/PROCESSES.md of appkit, 'Limits'); "
     "a test that kills the hub and checks that its children end, where the app has one"),
    ("v0.68.0", ("full",),
     "the Subject of the app's security matrix says what its hub turned on (appkit_testkit::subject::Subject): "
     "fn page_may_capture() -> true where the hub calls GuardRules::with_page_capture (tasks-desktop), else the "
     "matrix is red on the_page_captures_as_the_subject_says; fn tailnet_name() -> Some(<name>) where a subject "
     "starts the hub with GuardRules::with_tailnet_name, so the matrix asks the page through that host too"),
    ("v0.74.0", ("full", "kit", "cargo", "core"),
     "rolling.yml builds the newest green commit of main, not the tip: on: gains workflow_dispatch with "
     "an optional input sha; the concurrency block becomes `group: rolling` with `cancel-in-progress: false`; "
     "the prepare step gets `sha: ${{ github.event.inputs.sha }}` (empty after a workflow_run) and the job `if` "
     "runs for a workflow_dispatch too (`github.event_name == 'workflow_dispatch' || (conclusion == 'success' && "
     "event == 'push')`); the model is release-kit/README.md"),
    ("v0.75.0", ("full", "kit", "cargo", "core"),
     "rolling channels: the prepare step of rolling.yml gets the line `channels: latest` (the channels "
     "the app has switched on; default latest), and the README of the app names them. nightly = add `on: push: "
     "branches: [main]`, stable = add `on: schedule` (weekly) and a workflow_dispatch input; both then pass "
     "`channel:` to prepare and `tag:` to publish (the model is release-kit/README.md, `More rolling channels`)"),
    ("v0.81.0", ("full",),
     "tab completion: appkit_hub::cli::Verb has a new arm Completions(Shell); the app's match on the verb prints "
     "cli::completions_script(shell, &[<command>, <binary>], OWN_COMMANDS) and exits 0 (a wrong shell word is "
     "Parsed::Usage, exit 2 as before); the app's own usage text lists `completions <shell>` through "
     "cli::usage_lines; README of appkit, 'completions'"),
    ("v0.85.0", ("full", "kit", "cargo", "core"),
     "rolling.yml: latest builds nothing while a descendant of the newest green commit is still in CI, and the "
     "rolling run of that descendant's CI builds the older commit when the descendant is red. So the job `if` of "
     "prepare lets red runs through too (`github.event_name == 'workflow_dispatch' || "
     "github.event.workflow_run.event == 'push'`, no `conclusion == 'success'`), and the prepare job gets "
     "`actions: read` beside `contents: write`; `wait-for-descendants: false` on prepare builds every green state "
     "instead; the model is release-kit/README.md"),
    ("v0.99.0", ("full", "kit", "cargo", "core"),
     "install pages without a download piped into iex: the README and the release and rolling notes name the way "
     "through the browser (download the setup or program and SHA256SUMS, the check line, a double click or "
     "`<program> install`; the model is release-kit/README.md, 'How a person installs on Windows'), and publish "
     "warns on every page that still pipes one; install.ps1 now starts an NSIS or Inno setup with its wizard, "
     "silent only with -Silent, INSTALL_SILENT=1 or inside GitHub Actions, so a job that runs it elsewhere passes "
     "-Silent"),
    ("v0.100.0", ("full", "cargo"),
     "where the hub calls appkit_core::registry::remove_own when it ends: remove_own_with_secret(dir, instance, "
     "Some(&control.to_hex())) with the secret the hub wrote, so a secret that a next hub wrote before its record "
     "stays (remove_own takes whatever secret is there while hub.json still names the ending hub); a test where a "
     "next hub's secret is written between the end and the clean-up, where the app has one"),
    ("v0.117.0", ("full",),
     "every `Background` literal sets `version` (the app's env!(\"CARGO_PKG_VERSION\"), shown in Settings > Apps; "
     "a literal that only stands for another app's login entry may say \"0.0.0\"): the build fails without it"),
    ("v0.118.0", ("full", "cargo"),
     "the start of a hub takes the lock of the kit: `let starting = appkit_hub::instance::start_lock(&dir).await?;` in "
     "`serve` before the question `running_hub`, `drop(starting);` once hub.json is written; nothing fails without it, "
     "but two starts at once with the wanted port held by another program bring up two hubs; an app with a start lock "
     "of its own drops that one; a test that starts two hubs at once while a stranger that never answers holds the "
     "port, red without the lock; an app that lists the files of its config folder (its docs, an uninstall of its "
     "own) adds hub.start.lock"),
]


def version(tag: str) -> tuple[int, ...]:
    return tuple(int(part) for part in tag.lstrip("v").split("."))


def pinned_tag(app: Path, mode: str) -> str | None:
    """The tag of appkit the app holds now: Cargo.toml for an app with the crates, tools/release-kit.pin else."""
    rel, pattern = pin_file(mode)
    path = app / rel
    if not path.is_file():
        return None
    found = pattern.search(read_exact(path))
    return found.group(1) if found else None


def pin_file(mode: str) -> tuple[str, re.Pattern[str]]:
    """The file (relative to the app) that holds the app's tag of appkit, and the pattern that reads it."""
    if mode in ("full", "cargo"):
        return "Cargo.toml", CARGO_TAG
    if mode == "core":
        return "src-tauri/Cargo.toml", CARGO_TAG
    if mode == "workflows":
        return ".github/workflows/rolling.yml", RELEASE_KIT_TAG
    return "tools/release-kit.pin", PIN_TAG_VALUE


# The apps with crates of appkit, and where they keep them and their page: the folder of Cargo.toml and Cargo.lock,
# the crate `cargo update -p` moves (the other crates of the same tag come along), the folder of package.json and
# pnpm-lock.yaml (None: no page).
LAYOUT = {
    "full": (".", "appkit-hub", "ui"),
    "cargo": (".", "appkit-hub", None),
    "core": ("src-tauri", "appkit-core", "web"),
}


def lock_refresh(mode: str) -> dict:
    """The arguments of refresh_locks for the mode (an app at the root with appkit-hub takes the defaults)."""
    crates, crate, page_dir = LAYOUT[mode]
    more = {} if (crates, crate) == (".", "appkit-hub") else {"crates": crates, "crate": crate, "page_dir": page_dir}
    return {"page": page_dir is not None, **more}


# The packages of a page that pin appkit in an app without crates of it, and the one of them whose build is checked in:
# its folder and the folder it builds into. An app of the mode may lack one; one that is there has a pin.
PAGES = {"kit": ("ui", "e2e")}
BUILT = {"kit": ("ui", "dashboard")}


def page_packages(app: Path, mode: str) -> list[str]:
    """The folders of PAGES the app has."""
    return [sub for sub in PAGES.get(mode, ()) if (app / sub / "package.json").is_file()]


def page_tags(app: Path, mode: str, ref: str | None = None) -> list[str]:
    """The tags the packages of PAGES pin, in the clone's files or at the commit `ref`."""
    tags: list[str] = []
    for sub in PAGES.get(mode, ()):
        path = app / sub / "package.json"
        try:
            text = git(app, "show", f"{ref}:{sub}/package.json") if ref else read_exact(path) if path.is_file() else ""
        except RuntimeError:
            continue
        tags += UI_TAG.findall(text)
    return tags


def pin_checks(app: Path, mode: str) -> list[list[str]]:
    """The commands of the app's own checks after a bump, run in the app."""
    appkit_pin = [sys.executable, str(Path("tools") / "check-appkit-pin.py")]
    release_kit_pin = [sys.executable, str(Path("tools") / "check-release-kit-pin.py")]
    if mode in ("full", "cargo"):
        return [appkit_pin]
    if mode == "core":
        return [appkit_pin, release_kit_pin]
    if mode == "workflows":
        for script in COPY_CHECKS:
            if (app / script).is_file():
                return [[sys.executable, str(script), "--appkit-dir", str(APPKIT)]]
        raise RuntimeError(f"{app}: no check-release-kit-copy.py in tools/ or scripts/")
    return [release_kit_pin]


def pinned_tag_at(app: Path, mode: str, ref: str) -> str | None:
    """The tag of appkit the app holds at a commit (`git show <ref>:<file>`); None when the file or the pin is not there."""
    rel, pattern = pin_file(mode)
    try:
        text = git(app, "show", f"{ref}:{rel}")
    except RuntimeError:
        return None
    found = pattern.search(text)
    return found.group(1) if found else None


def compared_refs(app: Path) -> list[str]:
    """The branches the clone's pin is compared with: its upstream (when it has one) and origin/main (always, also when
    the clone tracks another branch: main is where the apps are released from)."""
    refs = []
    try:
        refs.append(git(app, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}").strip())
    except RuntimeError:
        pass
    if "origin/main" not in refs:
        refs.append("origin/main")
    return refs


def higher_pins(app: Path, mode: str, tag: str) -> list[str]:
    """Where the app already pins a newer appkit than `tag`: in the clone's files, or on its upstream or origin/main
    after a fetch. A ref that does not exist (no remote origin, no main there) is no finding.

    Two sessions bump the same app: the second, with an older tag, would lower the pin the first one set, and the
    app's code may already use what only the newer tag has (hub-desktop on v0.81.0 lowered to v0.80.0)."""
    found = []

    def highest(held: str | None, pages: list[str]) -> str | None:
        """The newest pin above the tag: the page of a kit app can be ahead of its release-kit."""
        above = [t for t in (held, *pages) if t and version(t) > version(tag)]
        return max(above, key=version, default=None)

    held = highest(pinned_tag(app, mode), page_tags(app, mode))
    if held:
        found.append(f"the clone pins {held}")
    refs = compared_refs(app)
    try:
        remotes = set(git(app, "remote").split())
    except RuntimeError:
        remotes = set()
    for remote in dict.fromkeys(ref.split("/", 1)[0] for ref in refs):
        if remote not in remotes:
            continue
        try:
            git(app, "fetch", "--quiet", remote)
        except RuntimeError as err:
            print(f"   note: could not fetch {remote} ({err}); comparing with what is known of it")
    for ref in refs:
        theirs = highest(pinned_tag_at(app, mode, ref), page_tags(app, mode, ref))
        if theirs:
            found.append(f"{ref} pins {theirs}")
    return found


def by_hand(app: Path, mode: str, tag: str, ref: str | None = None) -> list[str]:
    """What the app does by hand for a bump to `tag`: the notes of the tags after its pin up to `tag`. The pin is read
    where the bump is built: the clone's files, or the commit `ref` (a --worktree bump builds on HEAD or, when the clone
    is behind or diverged, on its upstream, which may already pin a newer tag than the clone's files)."""
    held = pinned_tag(app, mode) if ref is None else pinned_tag_at(app, mode, ref)
    if held is None:
        return []
    return [f"{note_tag}: {text}" for note_tag, modes, text in BY_HAND
            if mode in modes and version(held) < version(note_tag) <= version(tag)]
UI = re.compile(r"(github:WKDSteve/appkit#)v\d+\.\d+\.\d+(&path:(?:ui-kit|web-kit))(?=\")")
UI_TAG = re.compile(r"github:WKDSteve/appkit#(v\d+\.\d+\.\d+)&path:(?:ui-kit|web-kit)(?=\")")


def bump_workflow(text: str, tag: str, sha: str) -> tuple[str, int]:
    return USES.subn(lambda m: f"{m.group(1)}{sha}{m.group(2)}{tag}", text)


def bump_pin(text: str, tag: str, sha: str) -> tuple[str, int]:
    text, n_tag = PIN_TAG.subn(lambda m: f"{m.group(1)}{tag}", text)
    text, n_commit = PIN_COMMIT.subn(lambda m: f"{m.group(1)}{sha}", text)
    return text, min(n_tag, n_commit)


def bump_cargo(text: str, tag: str, _sha: str) -> tuple[str, int]:
    return CARGO.subn(lambda m: f"{m.group(1)}{tag}{m.group(2)}", text)


def bump_package_json(text: str, tag: str, _sha: str) -> tuple[str, int]:
    return UI.subn(lambda m: f"{m.group(1)}{tag}{m.group(2)}", text)


# Cargo projects of their own inside an app (their own Cargo.toml and Cargo.lock), moved with the app: testing-desktop's
# `mobile/` pins appkit-mobile and tauri-plugin-appkit. A missing one is no problem.
NESTED = ("mobile",)


def nested_pinned(app: Path) -> list[str]:
    """The nested projects of `app` whose Cargo.toml pins appkit."""
    found = []
    for sub in NESTED:
        manifest = app / sub / "Cargo.toml"
        if manifest.is_file() and "github.com/WKDSteve/appkit" in read_exact(manifest):
            found.append(sub)
    return found


# The folders the search for the crate pins of a workflows app does not enter: build output, packages of a page, git.
SKIP_DIRS = {"target", "node_modules", ".git"}
# The tag of one package of appkit in a Cargo.lock.
# The packages of a Cargo.lock whose source names this text are appkit's.
APPKIT_REPO = "github.com/WKDSteve/appkit"
LOCK_TAG = re.compile(r'^source = "git\+https://github\.com/WKDSteve/appkit\?tag=(v\d+\.\d+\.\d+)#', re.M)


def workflow_manifests(app: Path) -> list[Path]:
    """The Cargo.toml files of a workflows app that pin a crate of appkit by tag: takt's apps/takt-player
    (appkit-uninstall, appkit-check-start), streamtap's desktop/crates/streamtap-app and -sink. The other crates of
    the app (takt's fuzz/ and tools/) pin none and are not touched. A folder below the app that is a checkout of its
    own (it holds a `.git` file or folder: the worktree of another session under .claude/worktrees, a submodule) is
    not the app's and is not entered."""
    found = []
    for folder, dirs, files in os.walk(app):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not (Path(folder) / d / ".git").exists())
        if "Cargo.toml" in files and CARGO_TAG.search(read_exact(Path(folder) / "Cargo.toml")):
            found.append(Path(folder) / "Cargo.toml")
    return sorted(found)


def nearest_lock(app: Path, manifest: Path) -> Path | None:
    """The Cargo.lock of the workspace a manifest belongs to: the nearest one above it, inside the app."""
    for folder in manifest.parents:
        if (folder / "Cargo.lock").is_file():
            return folder / "Cargo.lock"
        if folder == app:
            return None
    return None


def workflow_locks(app: Path, mode: str, changes: dict[Path, str]) -> list[Path]:
    """The Cargo.lock of each workspace whose manifests the bump of a workflows app edits (takt: the root, streamtap:
    desktop/)."""
    if mode != "workflows":
        return []
    locks: list[Path] = []
    for path in changes:
        lock = nearest_lock(app, path) if path.name == "Cargo.toml" else None
        if lock is not None and lock not in locks:
            locks.append(lock)
    return locks


def check_lock_tags(lock: Path, tag: str) -> None:
    """Every crate of appkit in the lock carries `tag`; raise otherwise (a crate the refresh did not move)."""
    held = sorted(set(LOCK_TAG.findall(read_exact(lock))))
    if held and held != [tag]:
        raise RuntimeError(f"{lock}: appkit at {', '.join(held)} after the refresh, not only {tag}")


def refresh_workflow_lock(lock: Path, tag: str) -> None:
    """A workflows app's Cargo.lock follows the new tag: `cargo update -p` for every package of appkit in it (the
    crates of one tag move together), in the folder of the lock; then each of them must carry the tag."""
    names = appkit_packages(read_exact(lock))
    if names:
        update = ["cargo", "update"]
        for name in names:
            update += ["-p", name]
        run(update, lock.parent)
    check_lock_tags(lock, tag)


TOP_JOBS = re.compile(r"^jobs:\s*(?:#.*)?$")
JOB_KEY = re.compile(r"^(\s+)([A-Za-z0-9_-]+):\s*(?:#.*)?$")
PERMISSIONS = re.compile(r"^(\s*)permissions:\s*([^#]*?)\s*(?:#.*)?$")
ATTEST_OFF = re.compile(r"""^\s+attest:\s*['"]?false['"]?\s*(?:#.*)?$""")
ATTEST_NEEDS = ("id-token", "attestations")


def indent(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def granted(block: list[str]) -> set[str] | None:
    """The scopes a `permissions:` block grants `write` (all of them for write-all); None when there is no block.
    `block` is the lines of the job (or of the top of the workflow) the block may sit in, at its own indentation."""
    if not block:
        return None
    level = min((indent(line) for line in block if line.strip() and not line.lstrip().startswith("#")), default=0)
    for i, line in enumerate(block):
        m = PERMISSIONS.match(line)
        if not m or len(m.group(1)) != level:
            continue
        value = m.group(2)
        if value == "write-all":
            return set(ATTEST_NEEDS)
        if value.startswith("{"):
            pairs = (part.split(":", 1) for part in value.strip("{}").split(",") if ":" in part)
            return {k.strip() for k, v in pairs if v.strip() == "write"}
        if value:
            return set()  # read-all, or anything else that grants no write
        scopes = set()
        for inner in block[i + 1:]:
            if inner.strip() and indent(inner) <= level:
                break
            key, _, val = inner.strip().partition(":")
            if val.split("#", 1)[0].strip() == "write":
                scopes.add(key.strip())
        return scopes
    return None


def jobs_that_cannot_attest(text: str) -> list[str]:
    """The jobs of a workflow whose step `release-kit/publish` attests (since appkit v0.48, unless `attest: false`)
    but whose token may not: without `id-token: write` and `attestations: write` (of the job, else of the workflow)
    publish stops with "this job has no OIDC token" and nothing is put on the release."""
    lines = text.splitlines()
    start = next((i for i, line in enumerate(lines) if TOP_JOBS.match(line)), None)
    if start is None:
        return []
    top = lines[:start]
    jobs: list[tuple[str, list[str]]] = []
    job_level: int | None = None
    for line in lines[start + 1:]:
        if line.strip() and indent(line) == 0 and not line.startswith("#"):
            break  # the next key of the top
        m = JOB_KEY.match(line)
        if m and (job_level is None or len(m.group(1)) == job_level):
            job_level = len(m.group(1))
            jobs.append((m.group(2), []))
        elif jobs:
            jobs[-1][1].append(line)
    missing = []
    for name, body in jobs:
        if not any("release-kit/publish@" in line for line in body):
            continue
        if any(ATTEST_OFF.match(line) for line in body):
            continue
        scopes = granted(body)
        if scopes is None:
            scopes = granted(top) or set()
        if not set(ATTEST_NEEDS) <= scopes:
            missing.append(name)
    return missing


def appkit_packages(lock_text: str) -> list[str]:
    """The names of the packages a Cargo.lock takes from appkit's repository, in the order of the lock."""
    names: list[str] = []
    for block in lock_text.split("[[package]]"):
        name = next((line.split("=", 1)[1].strip().strip('"') for line in block.splitlines()
                     if line.startswith("name = ")), None)
        if name and APPKIT_REPO in block and name not in names:
            names.append(name)
    return names


def lock_edges(lock_text: str) -> dict[tuple[str, str, str], set[str]]:
    """Each package of a Cargo.lock, (name, version, source), with the set of its dependencies as "name version".
    The lock names a dependency without its version when it holds only one version of it; that version is filled in,
    so a second version of a crate coming into the lock changes no edge by itself."""
    packages: list[tuple[str, str, str, list[str]]] = []
    for block in lock_text.split("[[package]]")[1:]:
        name = re.search(r'^name = "([^"]+)"', block, re.M)
        version = re.search(r'^version = "([^"]+)"', block, re.M)
        if not (name and version):
            continue
        source = re.search(r'^source = "([^"]+)"', block, re.M)
        deps = re.search(r"^dependencies = \[(.*?)^\]", block, re.M | re.S)
        entries = re.findall(r'"([^"]+)"', deps.group(1)) if deps else []
        packages.append((name.group(1), version.group(1), source.group(1) if source else "", entries))
    versions: dict[str, list[str]] = {}
    for name, version, _, _ in packages:
        versions.setdefault(name, []).append(version)
    edges: dict[tuple[str, str, str], set[str]] = {}
    for name, version, source, entries in packages:
        resolved = set()
        for entry in entries:
            parts = entry.split(" ")
            held = versions.get(parts[0], [])
            dep_version = parts[1] if len(parts) > 1 else (held[0] if len(held) == 1 else "?")
            resolved.add(f"{parts[0]} {dep_version}")
        edges[(name, version, source)] = resolved
    return edges


def lock_drift(before: str, after: str) -> list[str]:
    """The dependency edges a lock refresh moved in packages outside appkit that are in both locks at the same
    version ("tempfile 3.27.0: windows-sys 0.61.2 -> 0.52.0"). Packages of appkit, and packages that came in or went
    with the new tag, are the bump itself and are not named."""
    old, new = lock_edges(before), lock_edges(after)
    found: list[str] = []
    for key in sorted(old.keys() & new.keys()):
        if APPKIT_REPO in key[2]:
            continue
        gone, came = old[key] - new[key], new[key] - old[key]
        names = sorted({edge.split(" ")[0] for edge in gone | came})
        moves = []
        for dep in names:
            was = ", ".join(sorted(e.split(" ")[1] for e in gone if e.split(" ")[0] == dep)) or "(none)"
            now = ", ".join(sorted(e.split(" ")[1] for e in came if e.split(" ")[0] == dep)) or "(none)"
            moves.append(f"{dep} {was} -> {now}")
        if moves:
            found.append(f"{key[0]} {key[1]}: " + "; ".join(moves))
    return found


DEPS = re.compile(r"^dependencies = \[.*?^\]", re.M | re.S)


def lock_blocks(text: str) -> list[tuple[tuple[str, str, str] | None, str]]:
    """A Cargo.lock cut into its pieces (the head, then each [[package]]), each with its (name, version, source) key."""
    out = []
    for part in re.split(r"(?=^\[\[package\]\])", text, flags=re.M):
        name = re.search(r'^name = "([^"]+)"', part, re.M)
        version = re.search(r'^version = "([^"]+)"', part, re.M)
        source = re.search(r'^source = "([^"]+)"', part, re.M)
        key = (name.group(1), version.group(1), source.group(1) if source else "") if name and version else None
        out.append((key, part))
    return out


def restore_edges(before: str, after: str) -> str:
    """`after` with the dependency list of each package outside appkit whose edges the refresh moved (what lock_drift
    names) put back to the one it had in `before`; the new tag of appkit and the packages that came or went with it stay.
    A package with no dependency list on one side is left as it is: lock_drift still names it."""
    old, new = lock_edges(before), lock_edges(after)
    moved = {k for k in old.keys() & new.keys() if APPKIT_REPO not in k[2] and old[k] != new[k]}
    was = {key: DEPS.search(part) for key, part in lock_blocks(before) if key in moved}
    result = []
    for key, part in lock_blocks(after):
        old_deps, now = was.get(key), DEPS.search(part)
        if old_deps and now:
            part = part[:now.start()] + old_deps.group(0) + part[now.end():]
        result.append(part)
    return "".join(result)


def locked_check(lock: Path) -> str | None:
    """None when Cargo takes the lock as it is (`cargo metadata --locked`), else the end of its complaint."""
    res = subprocess.run(["cargo", "metadata", "--locked", "--format-version", "1", "--quiet",
                          "--manifest-path", str(lock.parent / "Cargo.toml")],
                         capture_output=True, text=True, encoding="utf-8", errors="replace")
    if res.returncode == 0:
        return None
    return " / ".join((res.stderr or res.stdout).strip().splitlines()[-3:]) or "cargo metadata failed"


def gh_token() -> str:
    return subprocess.run(["gh", "auth", "token"], capture_output=True, text=True).stdout.strip()


def run_app_tests(app: Path, mode: str) -> None:
    """The unit tests of the app's page (`pnpm test` in its page folder) after the bump: a kit that takes over what
    the app did itself breaks them without any pin noticing (tasks-desktop, v0.74.0). An app without a page has none
    here. A folder without node_modules (a fresh worktree) is installed from its lock first."""
    page_dir = LAYOUT[mode][2] if mode in LAYOUT else BUILT.get(mode, (None,))[0]
    if not page_dir or not (app / page_dir / "package.json").is_file():
        return
    page = app / page_dir
    token = gh_token()
    pnpm = shutil.which("pnpm")
    if not pnpm:
        raise RuntimeError("pnpm is not on PATH")
    with tempfile.TemporaryDirectory() as folder:
        rc = Path(folder) / "pnpm-auth.npmrc"
        rc.write_text(f"//codeload.github.com/:_authToken={token}\n", encoding="utf-8")
        env = dict(os.environ, NPM_CONFIG_USERCONFIG=str(rc))
        try:
            if not (page / "node_modules").is_dir():
                run([pnpm, "install", "--frozen-lockfile"], page, env, secret=token)
            run([pnpm, "test"], page, env, secret=token)
        except RuntimeError as err:
            raise RuntimeError(f"the tests of {app.name} are red after the bump (--no-tests skips them): {err}") from err


def snapshot_locks(targets: list[Path]) -> dict[Path, str]:
    """The Cargo.lock files among a bump's targets, as they are before the refresh."""
    return {p: read_exact(p) for p in targets if p.name == "Cargo.lock" and p.is_file()}


def settle_lock_drift(before: dict[Path, str], root: Path, allow: bool) -> list[str]:
    """The edges the refresh moved outside appkit, one line each with its lock; raise unless `allow`. A bump of the kit
    should move the kit only: `cargo update -p` also frees edges whose range spans several 0.x lines (windows-sys), and
    check_lock_tags and the lock-age gate do not see them."""
    lines = []
    for lock, text in before.items():
        if not lock.is_file():
            continue
        moved = [f"{os.path.relpath(lock, root)}: {d}" for d in lock_drift(text, read_exact(lock))]
        if moved and not allow:
            # put the foreign edges back, and keep the result only when Cargo takes the lock as it is
            refreshed = read_exact(lock)
            lock.write_text(restore_edges(text, refreshed), encoding="utf-8", newline="")
            complaint = locked_check(lock)
            if complaint is None and not lock_drift(text, read_exact(lock)):
                for line in moved:
                    print(f"   put back outside appkit: {line}")
                continue
            lock.write_text(refreshed, encoding="utf-8", newline="")
            moved = [f"{m}   (not put back: {complaint or 'edges remain'})" for m in moved]
        lines += moved
    if lines and not allow:
        raise RuntimeError("the refresh moved dependencies outside appkit that could not be put back (--allow-lock-drift "
                           "to take them, named in the commit):\n      " + "\n      ".join(lines))
    for line in lines:
        print(f"   moved outside appkit: {line}")
    return lines


def commit_message(tag: str, drift: list[str]) -> str:
    """The message of a bump commit; edges the refresh moved outside appkit are named in its body."""
    head = f"chore(appkit): {tag} (release-kit actions, pins and lock files together; tools/bump-apps.py of appkit)"
    if not drift:
        return head
    return head + "\n\nThe lock refresh also moved, outside appkit:\n" + "\n".join(f"- {d}" for d in drift)


def read_exact(path: Path) -> str:
    """The text with its line endings as they are: read_text would turn CRLF into LF, and writing it back
    would change every line of the file."""
    with open(path, encoding="utf-8", newline="") as handle:
        return handle.read()


def plan(app: Path, mode: str, tag: str, sha: str) -> tuple[dict[Path, str], list[str]]:
    """The new text of every file that changes, and what is wrong (a place that should hold a pin and does not)."""
    changes: dict[Path, str] = {}
    problems: list[str] = []

    def apply(path: Path, fn, required: bool) -> None:
        if not path.is_file():
            if required:
                problems.append(f"{path}: not there")
            return
        old = read_exact(path)
        new, count = fn(old, tag, sha)
        if count == 0 and required:
            problems.append(f"{path}: no pin of appkit found in it")
        if new != old:
            changes[path] = new

    workflows = sorted((app / ".github" / "workflows").glob("*.y*ml"))
    for wf in workflows:
        apply(wf, bump_workflow, required=False)
    if not any(USES.search(read_exact(wf)) for wf in workflows):
        problems.append(f"{app}: no workflow takes an action of the release-kit")
    for wf in workflows:
        for job in jobs_that_cannot_attest(changes.get(wf, read_exact(wf))):
            problems.append(
                f"{wf}: job '{job}' publishes with the release-kit, which attests, but may not: give the job "
                "'id-token: write' and 'attestations: write' (or set attest: false on the step)"
            )
    apply(app / "tools" / "release-kit.pin", bump_pin, required=(mode in ("kit", "core")))
    if mode in LAYOUT:
        crates, _, page_dir = LAYOUT[mode]
        apply(app / crates / "Cargo.toml", bump_cargo, required=True)
        if crates == ".":
            for sub in NESTED:
                apply(app / sub / "Cargo.toml", bump_cargo, required=False)
        if page_dir:
            apply(app / page_dir / "package.json", bump_package_json, required=True)
    for sub in page_packages(app, mode):
        apply(app / sub / "package.json", bump_package_json, required=True)
    if mode == "workflows":
        for manifest in workflow_manifests(app):
            apply(manifest, bump_cargo, required=True)
            if nearest_lock(app, manifest) is None:
                problems.append(f"{manifest}: pins appkit, but no Cargo.lock is above it in the app")
    return changes, problems


def git(repo: Path, *args: str) -> str:
    res = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, encoding="utf-8",
                         errors="replace")
    if res.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)}: {res.stderr.strip() or res.stdout.strip()}")
    return res.stdout


def dirty_files(repo: Path, paths: list[Path]) -> list[str]:
    """Which of these paths have uncommitted changes (modified, staged or untracked)."""
    if not paths:
        return []
    rel = [os.path.relpath(p, repo).replace("\\", "/") for p in paths]
    out = git(repo, "status", "--porcelain", "--", *rel)
    return [line[3:].strip() for line in out.splitlines() if line.strip()]


NEVER_HEAD = "an app never takes it:"
NEVER_NAMES = re.compile(r"`v\d+\.\d+\.\d+`(?:(?:, | and |, and )`v\d+\.\d+\.\d+`)*")


def never_take(releasing: str) -> dict[str, str]:
    """The tags the list of docs/RELEASING.md names as wrong, each with what the list says of it.

    An entry is `   - `vA` and `vB`: why`, its other lines five spaces in; the list ends at the next numbered step or
    heading. Raises on everything else in between, on an entry whose names are not just tags, and when there is no list
    or no entry: what this cannot read could be a tag that goes through.
    """
    _, head, rest = releasing.partition(NEVER_HEAD)
    if not head:
        raise RuntimeError(f"docs/RELEASING.md has no list '{NEVER_HEAD}'")
    entries: list[str] = []
    for line in rest.splitlines()[1:]:
        if re.match(r"\d+\. |#", line):
            break
        if not line.strip():
            continue
        if line.startswith("   - "):
            entries.append(line[5:].strip())
        elif entries and re.match(r" {5}[^\s*+-]", line):
            entries[-1] += " " + line.strip()
        else:
            raise RuntimeError(f"docs/RELEASING.md: this line is no part of the list '{NEVER_HEAD}': {line[:60]}")
    found: dict[str, str] = {}
    for entry in entries:
        names, colon, why = entry.partition(":")
        if not colon or not NEVER_NAMES.fullmatch(names):
            raise RuntimeError(f"docs/RELEASING.md: this entry does not start with `vX.Y.Z` and a colon: {entry[:60]}")
        found.update(dict.fromkeys(re.findall(r"`([^`]+)`", names), why.strip()))
    if not found:
        raise RuntimeError(f"docs/RELEASING.md: the list '{NEVER_HEAD}' has no entry")
    return found


def wrong_tags(appkit: Path) -> dict[str, str]:
    """The list of this checkout and that of origin/main now: a clone that only fetched its tags holds an older one."""
    git(appkit, "fetch", "--quiet", "origin")
    there = git(appkit, "show", "origin/main:docs/RELEASING.md")
    return never_take((appkit / "docs" / "RELEASING.md").read_text(encoding="utf-8")) | never_take(there)


def resolve_tag(appkit: Path, tag: str) -> str:
    """The commit of the tag, the same here and on origin; raises when it is not on both."""
    local = git(appkit, "rev-parse", "--verify", f"{tag}^{{commit}}").strip()
    remote = git(appkit, "ls-remote", "origin", f"refs/tags/{tag}", f"refs/tags/{tag}^{{}}")
    peeled = plain = ""
    for line in remote.splitlines():
        sha, _, ref = line.partition("\t")
        if ref.endswith("^{}"):
            peeled = sha
        else:
            plain = sha
    on_origin = peeled or plain
    if not on_origin:
        raise RuntimeError(f"{tag} is not on origin: push it first (git push origin {tag})")
    if on_origin != local:
        raise RuntimeError(f"{tag} names {local[:12]} here and {on_origin[:12]} on origin")
    return local


def run(cmd: list[str], cwd: Path, env: dict[str, str] | None = None, secret: str = "") -> None:
    """Run a command; on failure raise with the last lines of its output, `secret` (a token) replaced by ***."""
    print(f"    $ {' '.join(cmd)}   (in {cwd.name})")
    res = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if res.returncode != 0:
        output = (res.stdout + res.stderr).strip()
        if secret:
            output = output.replace(secret, "***")
        raise RuntimeError("failed:\n      " + "\n      ".join(output.splitlines()[-12:]))


def refresh_locks(app: Path, page: bool = True, lockfile_only: bool = False, crates: str = ".",
                  crate: str = "appkit-hub", page_dir: str = "ui") -> None:
    """Cargo.lock and the pnpm lock follow the new tag; an app without a page (`page=False`) has only Cargo.lock.
    pnpm reads the private appkit from codeload.github.com: the token of the `gh` login goes into a file of this run
    only (never into the user's ~/.npmrc). `lockfile_only`: pnpm writes the lock and installs nothing (a fresh
    worktree has no node_modules). `crates`, `crate`, `page_dir`: where the app keeps them (LAYOUT)."""
    run(["cargo", "update", "-p", crate], app / crates)
    for sub in nested_pinned(app) if crates == "." else []:
        lock = app / sub / "Cargo.lock"
        names = appkit_packages(read_exact(lock)) if lock.is_file() else []
        if names:
            update = ["cargo", "update", "--manifest-path", str(Path(sub) / "Cargo.toml")]
            for name in names:
                update += ["-p", name]
            run(update, app)
    if page:
        with pnpm_login() as (pnpm, env, token):
            install_page(app / page_dir, lockfile_only, pnpm, env, token)


@contextlib.contextmanager
def pnpm_login():
    """pnpm, the environment it runs in and the token in there, for as long as the block lasts."""
    token = gh_token()
    if not token:
        raise RuntimeError("gh has no login (gh auth login): pnpm cannot read the private appkit")
    pnpm = shutil.which("pnpm")
    if not pnpm:
        raise RuntimeError("pnpm is not on PATH")
    with tempfile.TemporaryDirectory() as folder:
        rc = Path(folder) / "pnpm-auth.npmrc"
        rc.write_text(f"//codeload.github.com/:_authToken={token}\n", encoding="utf-8")
        yield pnpm, dict(os.environ, NPM_CONFIG_USERCONFIG=str(rc)), token


def install_page(folder: Path, lockfile_only: bool, pnpm: str, env: dict[str, str], token: str) -> None:
    """The pnpm lock of a page follows its package.json."""
    run([pnpm, "install", "--lockfile-only"] if lockfile_only else [pnpm, "install"], folder, env, secret=token)


def refresh_pages(app: Path, mode: str, lockfile_only: bool = False) -> None:
    """The pages of an app without crates of appkit (PAGES): their pnpm locks follow the new tag, and the page whose
    build is checked in (BUILT) is built anew. That one is installed also with `lockfile_only`: a build needs it."""
    subs = page_packages(app, mode)
    if not subs:
        return
    built = BUILT[mode][0]
    with pnpm_login() as (pnpm, env, token):
        for sub in subs:
            install_page(app / sub, lockfile_only and sub != built, pnpm, env, token)
        if built in subs:
            run([pnpm, "build"], app / built, env, secret=token)


def young_crates(output: str) -> list[tuple[str, str]]:
    """(name, version) of every crate check-lock-age.py calls too young."""
    return YOUNG.findall(output)


def registry_versions(lock_text: str, name: str) -> list[str]:
    """The versions of a crate from a registry in a Cargo.lock, read the way check-lock-age.py reads them."""
    found = []
    for block in lock_text.split("[[package]]")[1:]:
        n = re.search(r'^name = "([^"]+)"', block, re.M)
        v = re.search(r'^version = "([^"]+)"', block, re.M)
        if n and v and n.group(1) == name and re.search(r'^source = "registry\+', block, re.M):
            found.append(v.group(1))
    return found


def hold_back_version(appkit_lock: str, name: str, young: str) -> str | None:
    """The version to go back to: the one appkit's lock holds, when it holds exactly one other than the young one."""
    versions = [v for v in registry_versions(appkit_lock, name) if v != young]
    return versions[0] if len(versions) == 1 else None


def check_lock_age(app: Path, min_days: int, lock: Path | None = None) -> list[tuple[str, str]] | None:
    """The crates of the app's lock that are too young, by the app's own check; None when the app has no such check.
    `lock` is the lock file to check when it is not the one at the root of the app (streamtap's desktop/Cargo.lock,
    as its CI passes it). Raises when the check itself fails (crates.io not reachable: exit 2)."""
    script = Path("tools") / "check-lock-age.py"
    if not (app / script).is_file():
        return None
    cmd = [sys.executable, str(script), "--min-days", str(min_days)]
    if lock is not None and lock.resolve() != (app / "Cargo.lock").resolve():
        cmd += ["--lock", Path(os.path.relpath(lock, app)).as_posix()]
    print(f"    $ {' '.join(cmd)}   (in {app.name})")
    res = subprocess.run(cmd, cwd=app, capture_output=True, text=True, encoding="utf-8", errors="replace")
    young = young_crates(res.stdout)
    if res.returncode == 0 and not young:
        return []
    if res.returncode == 1 and young:
        return young
    output = (res.stdout + res.stderr).strip()
    raise RuntimeError("the lock-age check failed:\n      " + "\n      ".join(output.splitlines()[-12:]))


def settle_lock_age(app: Path, min_days: int, hold_back: bool, appkit_lock: Path, lock: Path | None = None) -> None:
    """Raise when the bump left a crate in the lock that is younger than the app's CI takes; with hold_back, first
    put each such crate back to the version of appkit's lock, then check again. `lock` as in check_lock_age; a held
    back crate is moved in the workspace of that lock."""
    young = check_lock_age(app, min_days, lock)
    if not young:
        return
    if hold_back:
        known = read_exact(appkit_lock) if appkit_lock.is_file() else ""
        workspace = lock.parent if lock is not None else app
        for name, version in young:
            target = hold_back_version(known, name, version)
            if target is None:
                continue
            run(["cargo", "update", "-p", f"{name}@{version}", "--precise", target], workspace)
            print(f"   held back: {name} {version} -> {target} (the version of appkit's Cargo.lock)")
        young = check_lock_age(app, min_days, lock) or []
        if not young:
            return
    names = ", ".join(f"{n} {v}" for n, v in young)
    hint = "" if hold_back else " (--hold-back puts them back to the version of appkit's Cargo.lock)"
    raise RuntimeError(f"younger than {min_days} days in Cargo.lock: {names}{hint}")


def lock_targets(app: Path, mode: str, changes: dict[Path, str]) -> list[Path]:
    """The files a bump writes: the edited ones and the lock files the refresh rewrites."""
    targets = list(changes)
    if mode in LAYOUT:
        crates, _, page_dir = LAYOUT[mode]
        targets.append(app / crates / "Cargo.lock")
        for sub in NESTED:
            if app / sub / "Cargo.toml" in changes:
                targets.append(app / sub / "Cargo.lock")
        if page_dir:
            targets.append(app / page_dir / "pnpm-lock.yaml")
    for sub in page_packages(app, mode):
        targets.append(app / sub / "pnpm-lock.yaml")
        if sub == BUILT[mode][0]:
            targets.append(app / BUILT[mode][1])
    targets += workflow_locks(app, mode, changes)
    return targets


def check_nested_pins(app: Path, changes: dict[Path, str]) -> None:
    """The app's own pin check against the lock of each nested project the bump moved."""
    for sub in NESTED:
        if app / sub / "Cargo.toml" in changes and (app / sub / "Cargo.lock").is_file():
            run([sys.executable, str(Path("tools") / "check-appkit-pin.py"), "--lock",
                 str(Path(sub) / "Cargo.lock")], app)


def choose_base(app: Path, branch: str, args: argparse.Namespace) -> tuple[str, str]:
    """The commit a --worktree bump is built on, and the upstream's name when that is not the clone's branch.

    Without an upstream the clone's HEAD. With one, it is fetched first: a branch level with it or only ahead keeps
    HEAD; a branch that is only behind is fast-forwarded first when the clone is clean (not in a dry run) and then
    keeps HEAD; a branch behind with uncommitted changes, or diverged, gives the upstream's tip, and the bump then
    stays on its own branch (the clone's branch would not take it as a fast-forward)."""
    head = git(app, "rev-parse", "HEAD").strip()
    try:
        upstream = git(app, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}").strip()
    except RuntimeError:
        return head, ""
    remote = upstream.split("/", 1)[0]
    try:
        git(app, "fetch", "--quiet", remote)
    except RuntimeError as err:
        print(f"   note: could not fetch {remote} ({err}); comparing with the last known {upstream}")
    tip = git(app, "rev-parse", upstream).strip()
    if tip == head or is_ancestor(app, tip, head):
        return head, ""
    if is_ancestor(app, head, tip):
        clean = git(app, "status", "--porcelain").strip() == ""
        if clean and not args.dry_run:
            git(app, "merge", "--ff-only", "--quiet", tip)
            print(f"   {branch} was behind {upstream}: fast-forwarded to {tip[:12]} first")
            return tip, ""
        why = "uncommitted changes in the clone" if not clean else "a dry run"
        print(f"   {branch} is behind {upstream} ({why}): the bump is built on {upstream} ({tip[:12]})")
    else:
        print(f"   {branch} and {upstream} have diverged: the bump is built on {upstream} ({tip[:12]})")
    return tip, upstream


def print_by_hand(notes: list[str]) -> None:
    for note in notes:
        print(f"   by hand, not part of the bump commit: {note}")


def is_ancestor(repo: Path, older: str, newer: str) -> bool:
    res = subprocess.run(["git", "-C", str(repo), "merge-base", "--is-ancestor", older, newer], capture_output=True)
    return res.returncode == 0


def bump_in_worktree(name: str, app: Path, mode: str, tag: str, sha: str, args: argparse.Namespace) -> bool:
    """The bump of one app in a throw-away worktree of its HEAD, committed there and moved into the clone's branch
    as a fast-forward (or left on bump/appkit-<tag>)."""
    try:
        branch = git(app, "symbolic-ref", "--quiet", "--short", "HEAD").strip()
    except RuntimeError:
        print("   skipped: the clone is on no branch (a detached HEAD): nothing to move the bump to")
        return False
    base, upstream = choose_base(app, branch, args)
    print_by_hand(by_hand(app, mode, tag, base))
    holder = Path(tempfile.mkdtemp(prefix=f"bump-{name}-"))
    tree = holder / name
    try:
        git(app, "worktree", "add", "--detach", str(tree), base)
        changes, problems = plan(tree, mode, tag, sha)
        if problems:
            print("   skipped, nothing written:\n     " + "\n     ".join(problems))
            return False
        if not changes:
            print(f"   already at {tag}")
            return True
        for path in changes:
            verb = "would edit" if args.dry_run else "edit"
            print(f"   {verb}: {os.path.relpath(path, tree)}   (in a worktree of {base[:12]})")
        if args.dry_run:
            return True
        for path, text in changes.items():
            path.write_text(text, encoding="utf-8", newline="")
        before = snapshot_locks(lock_targets(tree, mode, changes))
        try:
            crates = mode in LAYOUT
            locks = workflow_locks(tree, mode, changes)
            if crates and not args.no_lock:
                refresh_locks(tree, lockfile_only=True, **lock_refresh(mode))
            if not args.no_lock:
                refresh_pages(tree, mode, lockfile_only=True)
            for lock in locks if not args.no_lock else []:
                refresh_workflow_lock(lock, tag)
            for check in pin_checks(tree, mode):
                run(check, tree)
            if crates and not args.no_lock:
                check_nested_pins(tree, changes)
            if (crates or locks) and not args.no_lock:
                # A workflows app checks the lock of each workspace it moved (streamtap: desktop/Cargo.lock).
                for lock in [None] if crates else locks:
                    settle_lock_age(tree, getattr(args, "min_days", 7), getattr(args, "hold_back", False),
                                    Path(getattr(args, "appkit_lock", APPKIT / "Cargo.lock")), lock)
            drift = settle_lock_drift(before, tree, getattr(args, "allow_lock_drift", False))
            if not getattr(args, "no_tests", True):
                run_app_tests(tree, mode)
        except RuntimeError as err:
            print(f"   FAILED: {err}\n   (nothing committed; the worktree is removed)")
            return False
        files = [os.path.relpath(p, tree) for p in lock_targets(tree, mode, changes) if p.exists()]
        git(tree, "add", "--", *files)
        git(tree, "commit", "-m", commit_message(tag, drift), "--", *files)
        commit = git(tree, "rev-parse", "HEAD").strip()
        print(f"   ok: pins agree on {tag}, committed as {commit[:12]} in the worktree")
        if upstream:
            # built on the upstream, not on the clone's branch (behind with own changes, or diverged): the clone's
            # branch cannot take it as a fast-forward, so it waits on its own branch
            keep = f"bump/appkit-{tag}"
            git(app, "branch", "--force", keep, commit)
            print(f"   NOT moved into {branch}: it is not on {upstream} (see above); the commit stays on {keep}, "
                  f"built on {upstream}: git -C {app} push {upstream.split('/', 1)[0]} {keep}:{branch} after its "
                  f"check, then git -C {app} pull --rebase once the clone's own work is committed")
            return False
        try:
            # a fast-forward of the clone's branch; git refuses when the clone's own changes touch the same files
            git(app, "merge", "--ff-only", "--quiet", commit)
        except RuntimeError as err:
            keep = f"bump/appkit-{tag}"
            git(app, "branch", "--force", keep, commit)
            print(f"   NOT moved into {branch}: {err}\n   the commit stays on {keep}: "
                  f"git -C {app} merge --ff-only {keep} once the clone's own work is committed")
            return False
        print(f"   moved into {branch} (fast-forward; not pushed)")
        return True
    finally:
        try:
            git(app, "worktree", "remove", "--force", str(tree))
        except RuntimeError:
            pass
        shutil.rmtree(holder, ignore_errors=True)
        try:
            git(app, "worktree", "prune")
        except RuntimeError:
            pass


def bump_app(name: str, repos: Path, tag: str, sha: str, args: argparse.Namespace) -> bool:
    mode = APPS[name]
    app_dir = getattr(args, "app_dir", None)
    app = Path(app_dir) if app_dir else repos / name
    print(f"\n== {name} ({mode})")
    if not (app / ".git").exists():
        print("   skipped: no clone at " + str(app))
        return False
    higher = higher_pins(app, mode, tag)
    if higher:
        if not getattr(args, "allow_downgrade", False):
            verb = "would lower" if args.dry_run else "skipped, nothing written:"
            print(f"   {verb} the pin to {tag} ({'; '.join(higher)}): a bump never lowers it"
                  " (--allow-downgrade to lower it on purpose)")
            return False
        print(f"   lowering the pin to {tag} on purpose (--allow-downgrade; {'; '.join(higher)})")
    if getattr(args, "worktree", False):
        return bump_in_worktree(name, app, mode, tag, sha, args)
    print_by_hand(by_hand(app, mode, tag))
    changes, problems = plan(app, mode, tag, sha)
    if problems:
        print("   skipped, nothing written:\n     " + "\n     ".join(problems))
        return False
    if not changes:
        print(f"   already at {tag}")
        return True
    targets = lock_targets(app, mode, changes)
    dirty = dirty_files(app, [p for p in targets if p.exists()])
    if dirty:
        print("   skipped: uncommitted changes in files this bump edits (not mine to sweep in; --worktree bumps"
              " from HEAD):\n     " + "\n     ".join(dirty))
        return False
    for path in changes:
        print(f"   {'would edit' if args.dry_run else 'edit'}: {os.path.relpath(path, app)}")
    if args.dry_run:
        return True
    before = snapshot_locks(targets)
    for path, text in changes.items():
        path.write_text(text, encoding="utf-8", newline="")
    try:
        crates = mode in LAYOUT
        locks = workflow_locks(app, mode, changes)
        if crates and not args.no_lock:
            refresh_locks(app, **lock_refresh(mode))
        if not args.no_lock:
            refresh_pages(app, mode)
        for lock in locks if not args.no_lock else []:
            refresh_workflow_lock(lock, tag)
        for check in pin_checks(app, mode):
            run(check, app)
        if crates and not args.no_lock:
            check_nested_pins(app, changes)
        if (crates or locks) and not args.no_lock:
            for lock in [None] if crates else locks:
                settle_lock_age(app, getattr(args, "min_days", 7), getattr(args, "hold_back", False),
                                Path(getattr(args, "appkit_lock", APPKIT / "Cargo.lock")), lock)
        drift = settle_lock_drift(before, app, getattr(args, "allow_lock_drift", False))
        if not getattr(args, "no_tests", True):
            run_app_tests(app, mode)
    except RuntimeError as err:
        print(f"   FAILED: {err}\n   (files are edited, not committed: git -C {app} diff / git checkout -- . to undo)")
        return False
    print(f"   ok: pins agree on {tag}")
    if args.commit:
        files = [os.path.relpath(p, app) for p in targets if p.exists()]
        git(app, "add", "--", *files)
        # with the paths: only these files, whatever else the person has staged in the app stays staged
        git(app, "commit", "-m", commit_message(tag, drift), "--", *files)
        print("   committed (not pushed)")
    return True


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Move the apps to one tag of appkit.")
    parser.add_argument("tag", help="vX.Y.Z, already pushed to origin")
    parser.add_argument("--apps", default=",".join(APPS), help="comma separated (default: all of them)")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--commit", action="store_true", help="commit each app that was bumped (never pushes)")
    parser.add_argument("--no-lock", action="store_true", help="edit the files only: no cargo update / pnpm install / build")
    parser.add_argument("--min-days", type=int, default=7, help="the minimum age of a crate, as the apps' CI (default 7)")
    parser.add_argument("--hold-back", action="store_true",
                        help="put a crate the bump made too young back to the version of appkit's Cargo.lock")
    parser.add_argument("--worktree", action="store_true",
                        help="bump and commit each app in a worktree of its HEAD, then fast-forward the clone"
                             " (implies --commit)")
    parser.add_argument("--allow-lock-drift", action="store_true",
                        help="take a lock refresh that also moved dependencies outside appkit (named in the commit)")
    parser.add_argument("--allow-downgrade", action="store_true",
                        help="bump an app whose pin (in the clone or on its upstream) is newer than the tag")
    parser.add_argument("--repos-dir", help="folder with the clones (default: the parent of this clone)")
    parser.add_argument("--app-dir", help="the folder of the one app in --apps (a worktree whose name is not the app's,"
                                          " e.g. <repo>/.claude/worktrees/<chat>); instead of <repos-dir>/<app>")
    parser.add_argument("--no-tests", action="store_true",
                        help="do not run the app's unit tests (pnpm test in its page folder) after the bump")
    args = parser.parse_args(argv)

    if not TAG.match(args.tag):
        print(f"error: '{args.tag}' is not vX.Y.Z", file=sys.stderr)
        return 2
    names = [n.strip() for n in args.apps.split(",") if n.strip()]
    unknown = [n for n in names if n not in APPS]
    if unknown:
        print(f"error: unknown app(s): {', '.join(unknown)} (known: {', '.join(APPS)})", file=sys.stderr)
        return 2
    if args.app_dir and len(names) != 1:
        print("error: --app-dir needs exactly one app in --apps", file=sys.stderr)
        return 2
    appkit = APPKIT
    args.appkit_lock = appkit / "Cargo.lock"
    repos = Path(args.repos_dir) if args.repos_dir else appkit.parent
    try:
        wrong = wrong_tags(appkit).get(args.tag)
        if wrong is not None:
            raise RuntimeError(f"no app takes {args.tag} (docs/RELEASING.md): {wrong}")
        sha = resolve_tag(appkit, args.tag)
    except (OSError, RuntimeError) as err:
        print(f"error: {err}", file=sys.stderr)
        return 2
    print(f"{args.tag} = {sha}")
    results = {name: bump_app(name, repos, args.tag, sha, args) for name in names}
    bad = [n for n, ok in results.items() if not ok]
    print("\n" + ("all done" if not bad else f"NOT done: {', '.join(bad)}"))
    return 1 if bad else 0


if __name__ == "__main__":
    # Redirected on Windows, stdout has the code page: a character outside it (what an app's checks and tests print)
    # is printed escaped then, as stderr does, instead of ending the run.
    sys.stdout.reconfigure(errors="backslashreplace")
    sys.exit(main())
