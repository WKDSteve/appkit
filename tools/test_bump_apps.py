"""Tests of bump-apps.py: every place an app pins appkit is moved, nothing else changes, a place that holds no
pin is reported, and an app with uncommitted work in the files to edit is left alone. GitHub is never asked:
the tag and its commit are given, and git runs in throw-away repositories.

    python -m unittest discover tools
"""

import contextlib
import importlib.util
import io
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SPEC = importlib.util.spec_from_file_location("bump_apps", Path(__file__).with_name("bump-apps.py"))
bump = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bump)

OLD_SHA = "2d0f4a6921d11848bbb579e2760614e88723e42d"
NEW_SHA = "0123456789abcdef0123456789abcdef01234567"
WORKFLOW = (
    "jobs:\n  a:\n    permissions:\n      contents: write\n      id-token: write\n      attestations: write\n"
    "    steps:\n"
    f"      - uses: WKDSteve/appkit/release-kit/prepare@{OLD_SHA} # v0.23.1\n"
    f"      - uses: WKDSteve/appkit/release-kit/publish@{OLD_SHA} # v0.23.1\n"
    "      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6.1.0 (node24)\n"
)
PIN = f"# comment with tag = v9.9.9 in it\ntag = v0.23.1\ncommit = {OLD_SHA}\n"
CARGO = (
    '[workspace.dependencies]\n'
    'appkit-core = { git = "https://github.com/WKDSteve/appkit", tag = "v0.23.1" }\n'
    'appkit-hub = { git = "https://github.com/WKDSteve/appkit", tag = "v0.23.1" }\n'
    'serde = { version = "1" }\n'
)
PACKAGE = (
    '{\n  "dependencies": {\n    "appkit-ui": "github:WKDSteve/appkit#v0.23.1&path:ui-kit",\n'
    '    "appkit-web": "github:WKDSteve/appkit#v0.23.1&path:web-kit",\n    "svelte": "^5.0.0"\n  }\n}\n'
)


MOBILE_CARGO = (
    '[dependencies]\n'
    'appkit-mobile = { git = "https://github.com/WKDSteve/appkit", tag = "v0.23.1" }\n'
    'tauri-plugin-appkit = { git = "https://github.com/WKDSteve/appkit", tag = "v0.23.1" }\n'
)
MOBILE_LOCK = (
    'version = 4\n\n[[package]]\nname = "appkit-mobile"\nversion = "0.0.0"\n'
    'source = "git+https://github.com/WKDSteve/appkit?tag=v0.23.1#' + OLD_SHA + '"\n\n'
    '[[package]]\nname = "serde"\nversion = "1.0.0"\n'
    'source = "registry+https://github.com/rust-lang/crates.io-index"\n\n'
    '[[package]]\nname = "tauri-plugin-appkit"\nversion = "0.0.0"\n'
    'source = "git+https://github.com/WKDSteve/appkit?tag=v0.23.1#' + OLD_SHA + '"\n'
)


def add_mobile(app: Path) -> None:
    """A Cargo project of its own in `mobile/`, as testing-desktop has, pinning two crates of appkit."""
    (app / "mobile").mkdir()
    (app / "mobile" / "Cargo.toml").write_text(MOBILE_CARGO, encoding="utf-8", newline="")
    (app / "mobile" / "Cargo.lock").write_text(MOBILE_LOCK, encoding="utf-8", newline="")


def make_app(root: Path, name: str, full: bool) -> Path:
    app = root / name
    (app / ".github" / "workflows").mkdir(parents=True)
    (app / "tools").mkdir()
    (app / ".github" / "workflows" / "rolling.yml").write_text(WORKFLOW, encoding="utf-8", newline="")
    (app / "tools" / "release-kit.pin").write_text(PIN, encoding="utf-8", newline="")
    if full:
        (app / "ui").mkdir()
        (app / "Cargo.toml").write_text(CARGO, encoding="utf-8", newline="")
        (app / "ui" / "package.json").write_text(PACKAGE, encoding="utf-8", newline="")
    return app


def make_cargo_app(root: Path, name: str) -> Path:
    """An app like pult: workflows with the release-kit and the crates in Cargo.toml, no page, no release-kit.pin."""
    app = root / name
    (app / ".github" / "workflows").mkdir(parents=True)
    (app / "tools").mkdir()
    (app / ".github" / "workflows" / "rolling.yml").write_text(WORKFLOW, encoding="utf-8", newline="")
    (app / "Cargo.toml").write_text(CARGO, encoding="utf-8", newline="")
    (app / "Cargo.lock").write_text("version = 4\n", encoding="utf-8", newline="")
    return app


CORE_CARGO = (
    '[dependencies]\n'
    'appkit-core = { git = "https://github.com/WKDSteve/appkit", tag = "v0.23.1", version = "0.0.0" }\n'
    'tokio = { version = "1" }\n'
)
WEB_PACKAGE = (
    '{\n  "devDependencies": {\n    "appkit-web": "github:WKDSteve/appkit#v0.23.1&path:web-kit",\n'
    '    "esbuild": "0.25.0"\n  }\n}\n'
)


def make_core_app(root: Path, name: str = "docmap-desktop") -> Path:
    """An app like docmap-desktop: the workflows and tools/release-kit.pin, the crate appkit-core in src-tauri/ (no hub,
    no workspace at the root) and appkit-web in the page of web/, each with its lock file."""
    app = make_app(root, name, full=False)
    (app / "src-tauri").mkdir()
    (app / "web").mkdir()
    (app / "src-tauri" / "Cargo.toml").write_text(CORE_CARGO, encoding="utf-8", newline="")
    (app / "src-tauri" / "Cargo.lock").write_text("version = 4\n", encoding="utf-8", newline="")
    (app / "web" / "package.json").write_text(WEB_PACKAGE, encoding="utf-8", newline="")
    (app / "web" / "pnpm-lock.yaml").write_text("lockfileVersion: '9.0'\n", encoding="utf-8", newline="")
    return app


def make_workflows_app(root: Path, name: str, checker: str = "scripts") -> Path:
    """An app like takt or streamtap: only workflows pin appkit (ci-kit in ci.yml, release-kit in rolling.yml), and a
    copy check in tools/ or scripts/; no crate, no page, no release-kit.pin."""
    app = root / name
    (app / ".github" / "workflows").mkdir(parents=True)
    (app / ".github" / "workflows" / "rolling.yml").write_text(WORKFLOW, encoding="utf-8", newline="")
    ci = f"jobs:\n  plan:\n    steps:\n      - uses: WKDSteve/appkit/ci-kit/plan@{NEW_SHA} # v0.22.0\n"
    (app / ".github" / "workflows" / "ci.yml").write_text(ci, encoding="utf-8", newline="")
    if checker:
        (app / checker).mkdir()
        (app / checker / "check-release-kit-copy.py").write_text("# the app's copy check\n", encoding="utf-8")
    return app


WF_CARGO = (
    '[dependencies]\n'
    'appkit-uninstall = { git = "https://github.com/WKDSteve/appkit", tag = "v0.23.1", version = "0.0.0" }\n'
    'pollster = "0.4"\n'
)
WF_LOCK = (
    'version = 4\n\n[[package]]\nname = "appkit-uninstall"\nversion = "0.0.0"\n'
    'source = "git+https://github.com/WKDSteve/appkit?tag=v0.23.1#' + OLD_SHA + '"\n\n'
    '[[package]]\nname = "pollster"\nversion = "0.4.0"\n'
    'source = "registry+https://github.com/rust-lang/crates.io-index"\n'
)


def add_workflow_crates(app: Path, layout: str) -> list[Path]:
    """The crates of appkit a workflows app pins in Cargo.toml, as takt (`takt`: apps/takt-player, the lock at the root)
    or streamtap (`streamtap`: desktop/crates/*, the lock in desktop/); beside them a crate that pins nothing (fuzz/)
    and a copy in target/ that the search must not enter. Returns the manifests that pin appkit."""
    if layout == "takt":
        lock_dir, manifests = app, [app / "apps" / "takt-player" / "Cargo.toml"]
    else:
        lock_dir = app / "desktop"
        manifests = [lock_dir / "crates" / "streamtap-app" / "Cargo.toml",
                     lock_dir / "crates" / "streamtap-sink" / "Cargo.toml"]
    for manifest in manifests:
        manifest.parent.mkdir(parents=True)
        manifest.write_text(WF_CARGO, encoding="utf-8", newline="")
    lock_dir.mkdir(exist_ok=True)
    (lock_dir / "Cargo.lock").write_text(WF_LOCK, encoding="utf-8", newline="")
    (app / "fuzz").mkdir()
    (app / "fuzz" / "Cargo.toml").write_text('[dependencies]\nlibfuzzer-sys = "0.4"\n', encoding="utf-8")
    (app / "target" / "package" / "x").mkdir(parents=True)
    (app / "target" / "package" / "x" / "Cargo.toml").write_text(WF_CARGO, encoding="utf-8")
    return manifests


class BumpTextTest(unittest.TestCase):
    def test_workflow_moves_only_the_release_kit_lines(self) -> None:
        new, n = bump.bump_workflow(WORKFLOW, "v0.23.2", NEW_SHA)
        self.assertEqual(n, 2)
        self.assertEqual(new.count(f"@{NEW_SHA} # v0.23.2"), 2)
        self.assertNotIn(OLD_SHA, new)
        self.assertIn("actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6.1.0 (node24)", new)

    def test_the_ci_kit_lines_move_with_the_release_kit_ones(self) -> None:
        text = WORKFLOW + f"      - uses: WKDSteve/appkit/ci-kit/plan@{OLD_SHA} # v0.23.1\n"
        new, n = bump.bump_workflow(text, "v0.23.2", NEW_SHA)
        self.assertEqual(n, 3)
        self.assertNotIn(OLD_SHA, new)
        self.assertIn(f"ci-kit/plan@{NEW_SHA} # v0.23.2", new)

    def test_pin_file_moves_tag_and_commit_and_not_a_comment(self) -> None:
        new, n = bump.bump_pin(PIN, "v0.23.2", NEW_SHA)
        self.assertEqual(n, 1)
        self.assertIn("tag = v0.23.2\n", new)
        self.assertIn(f"commit = {NEW_SHA}\n", new)
        self.assertIn("# comment with tag = v9.9.9 in it", new)

    def test_cargo_and_package_json(self) -> None:
        cargo, n = bump.bump_cargo(CARGO, "v0.23.2", NEW_SHA)
        self.assertEqual(n, 2)
        self.assertEqual(cargo.count('tag = "v0.23.2"'), 2)
        self.assertIn('serde = { version = "1" }', cargo)
        package, m = bump.bump_package_json(PACKAGE, "v0.23.2", NEW_SHA)
        self.assertEqual(m, 2, "appkit-ui and appkit-web move together")
        self.assertIn("github:WKDSteve/appkit#v0.23.2&path:ui-kit", package)
        self.assertIn("github:WKDSteve/appkit#v0.23.2&path:web-kit", package)
        self.assertNotIn("v0.23.1", package)
        # Another folder of appkit is not a package this tool knows.
        _, k = bump.bump_package_json('"x": "github:WKDSteve/appkit#v0.23.1&path:ui-kit-old"', "v0.23.2", NEW_SHA)
        self.assertEqual(k, 0)
        self.assertIn('"svelte": "^5.0.0"', package)

    def test_a_second_run_changes_nothing(self) -> None:
        once, _ = bump.bump_workflow(WORKFLOW, "v0.23.2", NEW_SHA)
        twice, _ = bump.bump_workflow(once, "v0.23.2", NEW_SHA)
        self.assertEqual(once, twice)


class PlanTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def test_a_kit_only_app_edits_workflows_and_pin(self) -> None:
        app = make_app(self.tmp, "ai-desktop", full=False)
        changes, problems = bump.plan(app, "kit", "v0.23.2", NEW_SHA)
        self.assertEqual(problems, [])
        self.assertEqual({p.name for p in changes}, {"rolling.yml", "release-kit.pin"})

    def test_a_full_app_also_edits_cargo_and_the_page(self) -> None:
        app = make_app(self.tmp, "tasks-desktop", full=True)
        changes, problems = bump.plan(app, "full", "v0.23.2", NEW_SHA)
        self.assertEqual(problems, [])
        self.assertEqual({p.name for p in changes}, {"rolling.yml", "release-kit.pin", "Cargo.toml", "package.json"})

    def test_a_cargo_app_edits_workflows_and_cargo_only(self) -> None:
        app = make_cargo_app(self.tmp, "pult")
        changes, problems = bump.plan(app, "cargo", "v0.23.2", NEW_SHA)
        self.assertEqual(problems, [])
        self.assertEqual(set(changes), {app / ".github" / "workflows" / "rolling.yml", app / "Cargo.toml"})

    def test_pult_is_a_cargo_app(self) -> None:
        self.assertEqual(bump.APPS["pult"], "cargo")

    def test_docmap_desktop_is_a_core_app(self) -> None:
        self.assertEqual(bump.APPS["docmap-desktop"], "core")

    def test_a_core_app_edits_workflows_pin_its_crate_and_its_page(self) -> None:
        app = make_core_app(self.tmp)
        changes, problems = bump.plan(app, "core", "v0.23.2", NEW_SHA)
        self.assertEqual(problems, [])
        self.assertEqual(set(changes), {
            app / ".github" / "workflows" / "rolling.yml",
            app / "tools" / "release-kit.pin",
            app / "src-tauri" / "Cargo.toml",
            app / "web" / "package.json",
        })
        self.assertIn('tag = "v0.23.2"', changes[app / "src-tauri" / "Cargo.toml"])
        self.assertIn("appkit#v0.23.2&path:web-kit", changes[app / "web" / "package.json"])
        self.assertEqual(bump.pinned_tag(app, "core"), "v0.23.1", "the tag of appkit-core is the one the app holds")

    def test_a_core_app_without_its_crate_or_its_page_is_a_problem(self) -> None:
        for gone in (Path("src-tauri") / "Cargo.toml", Path("web") / "package.json", Path("tools") / "release-kit.pin"):
            with self.subTest(str(gone)):
                app = make_core_app(self.tmp, f"docmap-{gone.parts[0]}")
                (app / gone).unlink()
                _, problems = bump.plan(app, "core", "v0.23.2", NEW_SHA)
                self.assertTrue(any("not there" in p for p in problems), problems)

    def test_a_core_app_writes_both_lock_files(self) -> None:
        app = make_core_app(self.tmp)
        changes, _ = bump.plan(app, "core", "v0.23.2", NEW_SHA)
        targets = bump.lock_targets(app, "core", changes)
        self.assertIn(app / "src-tauri" / "Cargo.lock", targets)
        self.assertIn(app / "web" / "pnpm-lock.yaml", targets)
        self.assertNotIn(app / "Cargo.lock", targets)

    def test_takt_and_streamtap_are_workflows_apps(self) -> None:
        self.assertEqual(bump.APPS["takt"], "workflows")
        self.assertEqual(bump.APPS["streamtap"], "workflows")

    def test_a_workflows_app_edits_its_workflows_only_and_needs_no_pin_file(self) -> None:
        app = make_workflows_app(self.tmp, "takt")
        changes, problems = bump.plan(app, "workflows", "v0.23.2", NEW_SHA)
        self.assertEqual(problems, [])
        self.assertEqual({p.name for p in changes}, {"rolling.yml", "ci.yml"})

    def test_the_tag_a_workflows_app_holds_is_the_release_kit_one_of_rolling_yml(self) -> None:
        # ci.yml takes ci-kit at v0.22.0, rolling.yml release-kit at v0.23.1: the release-kit one is what the app holds
        app = make_workflows_app(self.tmp, "takt")
        self.assertEqual(bump.pinned_tag(app, "workflows"), "v0.23.1")

    def test_a_workflows_app_also_moves_the_crates_of_appkit_its_cargo_toml_files_pin(self) -> None:
        for layout, lock in (("takt", Path("Cargo.lock")), ("streamtap", Path("desktop") / "Cargo.lock")):
            with self.subTest(layout):
                app = make_workflows_app(self.tmp, layout)
                manifests = add_workflow_crates(app, layout)
                changes, problems = bump.plan(app, "workflows", "v0.23.2", NEW_SHA)
                self.assertEqual(problems, [])
                self.assertEqual(
                    set(changes),
                    {app / ".github" / "workflows" / "rolling.yml", app / ".github" / "workflows" / "ci.yml",
                     *manifests},
                    "fuzz/ pins nothing, target/ is not searched",
                )
                for manifest in manifests:
                    self.assertIn('tag = "v0.23.2", version = "0.0.0"', changes[manifest])
                self.assertEqual(bump.workflow_locks(app, "workflows", changes), [app / lock])
                self.assertIn(app / lock, bump.lock_targets(app, "workflows", changes))

    def test_a_worktree_of_another_session_inside_a_workflows_app_is_not_touched(self) -> None:
        app = make_workflows_app(self.tmp, "takt")
        manifests = add_workflow_crates(app, "takt")
        other = app / ".claude" / "worktrees" / "install-zeilen"
        (other / "apps" / "takt-player").mkdir(parents=True)
        (other / "apps" / "takt-player" / "Cargo.toml").write_text(WF_CARGO, encoding="utf-8", newline="")
        (other / "Cargo.lock").write_text(WF_LOCK, encoding="utf-8", newline="")
        (other / ".git").write_text("gitdir: ../../../.git/worktrees/install-zeilen\n", encoding="utf-8")
        changes, problems = bump.plan(app, "workflows", "v0.23.2", NEW_SHA)
        self.assertEqual(problems, [])
        self.assertEqual(bump.workflow_manifests(app), manifests)
        self.assertFalse(any(other in path.parents for path in changes), sorted(changes))

    def test_a_crate_pin_of_a_workflows_app_without_a_lock_above_it_is_a_problem(self) -> None:
        app = make_workflows_app(self.tmp, "takt")
        add_workflow_crates(app, "takt")
        (app / "Cargo.lock").unlink()
        _, problems = bump.plan(app, "workflows", "v0.23.2", NEW_SHA)
        self.assertTrue(any("takt-player" in p and "no Cargo.lock" in p for p in problems), problems)

    def test_a_place_without_a_pin_is_a_problem_not_a_silent_skip(self) -> None:
        app = make_app(self.tmp, "tasks-desktop", full=True)
        (app / "Cargo.toml").write_text("[workspace.dependencies]\nserde = \"1\"\n", encoding="utf-8")
        _, problems = bump.plan(app, "full", "v0.23.2", NEW_SHA)
        self.assertTrue(any("Cargo.toml" in p and "no pin" in p for p in problems), problems)

    def test_an_app_that_uses_no_action_of_the_kit_is_a_problem(self) -> None:
        app = make_app(self.tmp, "ai-desktop", full=False)
        (app / ".github" / "workflows" / "rolling.yml").write_text("jobs: {}\n", encoding="utf-8")
        _, problems = bump.plan(app, "kit", "v0.23.2", NEW_SHA)
        self.assertTrue(any("no workflow takes an action" in p for p in problems), problems)


    def test_a_publish_job_that_may_not_attest_is_a_problem_and_nothing_is_written(self) -> None:
        app = make_app(self.tmp, "testing-desktop", full=True)
        wf = app / ".github" / "workflows" / "rolling.yml"
        wf.write_text(WORKFLOW.replace("      id-token: write\n", ""), encoding="utf-8")
        _, problems = bump.plan(app, "full", "v0.23.2", NEW_SHA)
        self.assertTrue(any("job 'a'" in p and "id-token: write" in p for p in problems), problems)


PUBLISH = f"      - uses: WKDSteve/appkit/release-kit/publish@{OLD_SHA} # v0.50.0\n"


class AttestPermissionsTest(unittest.TestCase):
    def check(self, text: str) -> list[str]:
        return bump.jobs_that_cannot_attest(text)

    def test_a_publish_job_needs_both_scopes(self) -> None:
        only_contents = "jobs:\n  publish:\n    permissions:\n      contents: write\n    steps:\n" + PUBLISH
        self.assertEqual(self.check(only_contents), ["publish"])
        one = only_contents.replace("contents: write\n", "contents: write\n      id-token: write\n")
        self.assertEqual(self.check(one), ["publish"])
        both = one.replace("id-token: write\n", "id-token: write   # attest\n      attestations: write\n")
        self.assertEqual(self.check(both), [])

    def test_the_workflow_grants_them_when_the_job_has_no_block_of_its_own(self) -> None:
        top = "permissions:\n  id-token: write\n  attestations: write\n"
        self.assertEqual(self.check(top + "jobs:\n  publish:\n    steps:\n" + PUBLISH), [])
        # A block of the job replaces the workflow's wholly (GitHub's rule).
        own = top + "jobs:\n  publish:\n    permissions:\n      contents: write\n    steps:\n" + PUBLISH
        self.assertEqual(self.check(own), ["publish"])
        self.assertEqual(self.check("jobs:\n  publish:\n    steps:\n" + PUBLISH), ["publish"])

    def test_write_all_and_an_inline_mapping_count_read_all_does_not(self) -> None:
        job = "jobs:\n  publish:\n    permissions: {}\n    steps:\n" + PUBLISH
        self.assertEqual(self.check(job.replace("{}", "write-all")), [])
        inline = job.replace("{}", "{ contents: write, id-token: write, attestations: write }")
        self.assertEqual(self.check(inline), [])
        self.assertEqual(self.check(job.replace("{}", "read-all")), ["publish"])

    def test_attest_false_needs_neither_and_other_jobs_are_not_asked(self) -> None:
        off = "jobs:\n  publish:\n    steps:\n" + PUBLISH + "        with:\n          attest: false\n"
        self.assertEqual(self.check(off), [])
        prepare = PUBLISH.replace("publish@", "prepare@")
        self.assertEqual(self.check("jobs:\n  prepare:\n    steps:\n" + prepare), [])

    def test_only_the_jobs_that_publish_are_named_and_a_nested_key_is_no_job(self) -> None:
        text = (
            "on:\n  push:\njobs:\n  build:\n    steps:\n      - run: echo\n"
            "  publish:\n    needs: [build]\n    steps:\n" + PUBLISH + "        with:\n          tag: latest\n"
        )
        self.assertEqual(self.check(text), ["publish"])


class DirtyTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def git(self, *args: str) -> None:
        subprocess.run(["git", "-C", str(self.tmp), "-c", "user.name=t", "-c", "user.email=t@t", *args],
                       check=True, capture_output=True)

    def test_uncommitted_work_in_a_file_to_edit_is_seen(self) -> None:
        self.git("init", "-q")
        (self.tmp / "a.txt").write_text("a\n")
        (self.tmp / "b.txt").write_text("b\n")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "x")
        self.assertEqual(bump.dirty_files(self.tmp, [self.tmp / "a.txt", self.tmp / "b.txt"]), [])
        (self.tmp / "a.txt").write_text("changed\n")
        self.assertEqual(bump.dirty_files(self.tmp, [self.tmp / "a.txt", self.tmp / "b.txt"]), ["a.txt"])
        self.assertEqual(bump.dirty_files(self.tmp, [self.tmp / "b.txt"]), [])


class BumpAppTest(unittest.TestCase):
    """bump_app end to end in throw-away git repositories; the lock refresh and the pin check are replaced."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.args = type("Args", (), {"dry_run": False, "commit": False, "no_lock": False})()

    def git(self, app: Path, *args: str) -> str:
        res = subprocess.run(["git", "-C", str(app), "-c", "user.name=t", "-c", "user.email=t@t", *args],
                             check=True, capture_output=True, text=True)
        return res.stdout

    def repo(self, name: str, full: bool) -> Path:
        app = make_app(self.tmp, name, full)
        self.git(app, "init", "-q")
        self.git(app, "add", ".")
        self.git(app, "commit", "-q", "-m", "start")
        return app

    def test_a_kit_app_is_bumped_checked_and_committed(self) -> None:
        app = self.repo("ai-desktop", full=False)
        self.args.commit = True
        with mock.patch.object(bump, "run") as run:
            self.assertTrue(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertIn(f"@{NEW_SHA} # v0.23.2", (app / ".github" / "workflows" / "rolling.yml").read_text())
        self.assertEqual(self.git(app, "status", "--porcelain").strip(), "")
        self.assertEqual(len(self.git(app, "log", "--oneline").splitlines()), 2)
        self.assertEqual(run.call_args.args[0][-1], str(Path("tools") / "check-release-kit-pin.py"))

    def test_a_full_app_refreshes_the_locks_and_runs_its_own_check(self) -> None:
        app = self.repo("tasks-desktop", full=True)
        with mock.patch.object(bump, "run") as run, mock.patch.object(bump, "refresh_locks") as refresh:
            self.assertTrue(bump.bump_app("tasks-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        refresh.assert_called_once_with(app, page=True)
        self.assertEqual(run.call_args.args[0][-1], str(Path("tools") / "check-appkit-pin.py"))
        self.assertIn('tag = "v0.23.2"', (app / "Cargo.toml").read_text())

    def test_a_cargo_app_refreshes_cargo_lock_only_runs_its_check_and_commits_the_lock(self) -> None:
        app = make_cargo_app(self.tmp, "pult")
        self.git(app, "init", "-q")
        self.git(app, "add", ".")
        self.git(app, "commit", "-q", "-m", "start")
        self.args.commit = True

        def refresh(target: Path, page: bool = True) -> None:
            (target / "Cargo.lock").write_text("version = 4\n# refreshed\n", encoding="utf-8")

        with mock.patch.object(bump, "run") as run, mock.patch.object(bump, "refresh_locks", side_effect=refresh) as fake:
            self.assertTrue(bump.bump_app("pult", self.tmp, "v0.23.2", NEW_SHA, self.args))
        fake.assert_called_once_with(app, page=False)
        self.assertEqual(run.call_args.args[0][-1], str(Path("tools") / "check-appkit-pin.py"))
        self.assertIn('tag = "v0.23.2"', (app / "Cargo.toml").read_text())
        self.assertEqual(self.git(app, "status", "--porcelain").strip(), "", "the lock is in the commit")

    def test_a_workflows_app_runs_its_copy_check_against_this_clone_and_commits_the_workflows(self) -> None:
        for name, checker in (("takt", "scripts"), ("streamtap", "tools")):
            with self.subTest(name):
                app = make_workflows_app(self.tmp, name, checker)
                self.git(app, "init", "-q")
                self.git(app, "add", ".")
                self.git(app, "commit", "-q", "-m", "start")
                self.args.commit = True
                with mock.patch.object(bump, "run") as run, mock.patch.object(bump, "refresh_locks") as refresh:
                    self.assertTrue(bump.bump_app(name, self.tmp, "v0.23.2", NEW_SHA, self.args))
                refresh.assert_not_called()
                run.assert_called_once()
                self.assertEqual(run.call_args.args[0][1:],
                                 [str(Path(checker) / "check-release-kit-copy.py"), "--appkit-dir", str(bump.APPKIT)])
                self.assertIn(f"release-kit/publish@{NEW_SHA} # v0.23.2",
                              (app / ".github" / "workflows" / "rolling.yml").read_text())
                self.assertEqual(self.git(app, "status", "--porcelain").strip(), "")
                self.assertEqual(len(self.git(app, "log", "--oneline").splitlines()), 2)

    def test_a_workflows_app_with_crates_refreshes_their_lock_and_commits_pins_and_lock(self) -> None:
        for layout in ("takt", "streamtap"):
            with self.subTest(layout):
                app = make_workflows_app(self.tmp, layout)
                add_workflow_crates(app, layout)
                lock = app / "Cargo.lock" if layout == "takt" else app / "desktop" / "Cargo.lock"
                self.git(app, "init", "-q")
                self.git(app, "add", ".")
                self.git(app, "commit", "-q", "-m", "start")
                self.args.commit = True
                calls = []

                def fake_run(cmd: list[str], cwd: Path, *_: object, **__: object) -> None:
                    calls.append((cmd, cwd))
                    if cmd[:2] == ["cargo", "update"]:
                        lock.write_text(WF_LOCK.replace("tag=v0.23.1#" + OLD_SHA, "tag=v0.23.2#" + NEW_SHA),
                                        encoding="utf-8", newline="")

                with mock.patch.object(bump, "run", side_effect=fake_run):
                    self.assertTrue(bump.bump_app(layout, self.tmp, "v0.23.2", NEW_SHA, self.args))
                self.assertEqual(calls[0], (["cargo", "update", "-p", "appkit-uninstall"], lock.parent))
                self.assertIn("check-release-kit-copy.py", calls[-1][0][1])
                self.assertIn("tag=v0.23.2#", lock.read_text())
                self.assertEqual(self.git(app, "status", "--porcelain").strip(), "", "pins and lock are committed")
                shown = self.git(app, "show", "--name-only", "--format=", "HEAD").split()
                self.assertIn(lock.relative_to(app).as_posix(), shown)
                self.assertNotIn("fuzz/Cargo.toml", shown)

    def test_a_workflows_lock_the_refresh_left_on_the_old_tag_fails_and_commits_nothing(self) -> None:
        app = make_workflows_app(self.tmp, "takt")
        add_workflow_crates(app, "takt")
        self.git(app, "init", "-q")
        self.git(app, "add", ".")
        self.git(app, "commit", "-q", "-m", "start")
        self.args.commit = True
        out = io.StringIO()
        with mock.patch.object(bump, "run"), contextlib.redirect_stdout(out):
            self.assertFalse(bump.bump_app("takt", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertIn("appkit at v0.23.1 after the refresh", out.getvalue())
        self.assertEqual(len(self.git(app, "log", "--oneline").splitlines()), 1)

    def test_a_workflows_app_without_a_copy_check_is_a_failure_and_commits_nothing(self) -> None:
        app = make_workflows_app(self.tmp, "takt", checker="")
        self.git(app, "init", "-q")
        self.git(app, "add", ".")
        self.git(app, "commit", "-q", "-m", "start")
        self.args.commit = True
        with mock.patch.object(bump, "run") as run:
            self.assertFalse(bump.bump_app("takt", self.tmp, "v0.23.2", NEW_SHA, self.args))
        run.assert_not_called()
        self.assertEqual(len(self.git(app, "log", "--oneline").splitlines()), 1)

    def test_a_core_app_refreshes_both_locks_runs_both_checks_and_commits_them(self) -> None:
        app = make_core_app(self.tmp)
        self.git(app, "init", "-q")
        self.git(app, "add", ".")
        self.git(app, "commit", "-q", "-m", "start")
        self.args.commit = True

        def refresh(target: Path, **_: object) -> None:
            (target / "src-tauri" / "Cargo.lock").write_text("version = 4\n# refreshed\n", encoding="utf-8")
            (target / "web" / "pnpm-lock.yaml").write_text("lockfileVersion: '9.0'\n# refreshed\n", encoding="utf-8")

        with mock.patch.object(bump, "run") as run, mock.patch.object(bump, "refresh_locks", side_effect=refresh) as fake:
            self.assertTrue(bump.bump_app("docmap-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        fake.assert_called_once_with(app, page=True, crates="src-tauri", crate="appkit-core", page_dir="web")
        self.assertEqual([c.args[0][-1] for c in run.call_args_list],
                         [str(Path("tools") / "check-appkit-pin.py"), str(Path("tools") / "check-release-kit-pin.py")])
        self.assertIn('tag = "v0.23.2"', (app / "src-tauri" / "Cargo.toml").read_text())
        self.assertIn("appkit#v0.23.2&path:web-kit", (app / "web" / "package.json").read_text())
        self.assertEqual(self.git(app, "status", "--porcelain").strip(), "", "both locks are in the commit")
        self.assertEqual(len(self.git(app, "log", "--oneline").splitlines()), 2)

    def test_the_refresh_of_a_core_app_runs_in_its_crate_and_its_page(self) -> None:
        app = make_core_app(self.tmp)
        done = mock.Mock(stdout="token\n")
        with mock.patch.object(bump, "run") as run, mock.patch.object(bump.shutil, "which", return_value="pnpm"), \
                mock.patch.object(bump.subprocess, "run", return_value=done):
            bump.refresh_locks(app, page=True, crates="src-tauri", crate="appkit-core", page_dir="web")
        calls = [(c.args[0], c.args[1]) for c in run.call_args_list]
        self.assertEqual(calls, [(["cargo", "update", "-p", "appkit-core"], app / "src-tauri"),
                                 (["pnpm", "install"], app / "web")])

    def test_the_refresh_of_an_app_without_a_page_runs_no_pnpm(self) -> None:
        with mock.patch.object(bump, "run") as run, mock.patch.object(bump.shutil, "which") as which:
            bump.refresh_locks(self.tmp, page=False)
        run.assert_called_once()
        self.assertEqual(run.call_args.args[0], ["cargo", "update", "-p", "appkit-hub"])
        which.assert_not_called()

    def test_a_failing_lock_refresh_is_a_failure_and_leaves_the_edits_uncommitted(self) -> None:
        app = self.repo("tasks-desktop", full=True)
        self.args.commit = True
        with mock.patch.object(bump, "run"), mock.patch.object(bump, "refresh_locks", side_effect=RuntimeError("no network")):
            self.assertFalse(bump.bump_app("tasks-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertEqual(len(self.git(app, "log", "--oneline").splitlines()), 1, "nothing was committed")
        self.assertIn("Cargo.toml", self.git(app, "status", "--porcelain"))

    def test_a_failing_pin_check_is_a_failure_and_commits_nothing(self) -> None:
        app = self.repo("ai-desktop", full=False)
        self.args.commit = True
        with mock.patch.object(bump, "run", side_effect=RuntimeError("pins differ")):
            self.assertFalse(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertEqual(len(self.git(app, "log", "--oneline").splitlines()), 1)

    def test_uncommitted_work_in_a_file_to_edit_skips_the_app_untouched(self) -> None:
        app = self.repo("ai-desktop", full=False)
        mine = app / ".github" / "workflows" / "rolling.yml"
        mine.write_text(WORKFLOW + "# someone else's work\n", encoding="utf-8", newline="")
        with mock.patch.object(bump, "run") as run:
            self.assertFalse(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        run.assert_not_called()
        self.assertEqual(mine.read_text(), WORKFLOW + "# someone else's work\n", "the file was not touched")
        self.assertIn(OLD_SHA, (app / "tools" / "release-kit.pin").read_text(), "no other file was touched either")

    def test_dry_run_writes_nothing(self) -> None:
        app = self.repo("ai-desktop", full=False)
        self.args.dry_run = True
        self.assertTrue(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertEqual(self.git(app, "status", "--porcelain").strip(), "")

    def test_line_endings_of_the_files_stay_as_they_are(self) -> None:
        # A CRLF file must not be rewritten as LF (a diff of every line) and its pin lines must still be found.
        app = self.repo("ai-desktop", full=False)
        for path in (app / ".github" / "workflows" / "rolling.yml", app / "tools" / "release-kit.pin"):
            path.write_bytes(path.read_bytes().replace(b"\n", b"\r\n"))
        self.git(app, "-c", "core.autocrlf=false", "commit", "-q", "-am", "crlf")
        with mock.patch.object(bump, "run"):
            self.assertTrue(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        for path in (app / ".github" / "workflows" / "rolling.yml", app / "tools" / "release-kit.pin"):
            data = path.read_bytes()
            self.assertIn(NEW_SHA.encode(), data)
            self.assertEqual(data.count(b"\n"), data.count(b"\r\n"), f"{path.name} lost its CRLF")
        diff = self.git(app, "-c", "core.autocrlf=false", "diff", "--numstat")
        self.assertEqual(sum(int(line.split()[0]) for line in diff.splitlines()), 4, diff)  # 2 + 2 lines, not whole files

    def test_a_commit_takes_only_the_files_of_the_bump(self) -> None:
        # Something the person had staged in the app is not swept into the bump commit.
        app = self.repo("ai-desktop", full=False)
        (app / "other.txt").write_text("not mine\n")
        self.git(app, "add", "other.txt")
        self.args.commit = True
        with mock.patch.object(bump, "run"):
            self.assertTrue(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertNotIn("other.txt", self.git(app, "show", "--name-only", "--format=", "HEAD"))
        self.assertIn("A  other.txt", self.git(app, "status", "--porcelain"))

    def test_the_token_is_not_printed_when_a_command_fails(self) -> None:
        with self.assertRaises(RuntimeError) as caught:
            bump.run([sys.executable, "-c", "import sys; print('//codeload.github.com/:_authToken=s3cret-token'); sys.exit(1)"],
                     self.tmp, secret="s3cret-token")
        self.assertNotIn("s3cret-token", str(caught.exception))
        self.assertIn("***", str(caught.exception))

    def test_an_app_that_is_already_there_is_ok(self) -> None:
        self.repo("ai-desktop", full=False)
        with mock.patch.object(bump, "run"):
            self.assertTrue(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
            self.git(self.tmp / "ai-desktop", "commit", "-q", "-am", "bumped")
            self.assertTrue(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))


class PageOfAKitAppTest(unittest.TestCase):
    """ai-desktop: no crate of appkit, but two packages that pin appkit-ui, and the build of one of them checked in."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.args = type("Args", (), {"dry_run": False, "commit": True, "no_lock": False, "no_tests": False})()
        self.app = make_app(self.tmp, "ai-desktop", full=False)
        for sub in ("ui", "e2e"):
            (self.app / sub).mkdir()
            (self.app / sub / "package.json").write_text(PACKAGE, encoding="utf-8", newline="")
            (self.app / sub / "pnpm-lock.yaml").write_text("v0.23.1\n", encoding="utf-8", newline="")
        (self.app / "dashboard").mkdir()
        (self.app / "dashboard" / "app.js").write_text("old\n", encoding="utf-8", newline="")
        (self.app / "dashboard" / "gone.js").write_text("old\n", encoding="utf-8", newline="")
        (self.app / ".gitignore").write_text("node_modules/\n", encoding="utf-8", newline="")
        self.git("init", "-q")
        self.git("config", "user.name", "t")
        self.git("config", "user.email", "t@t")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "start")
        self.ran: list[tuple[str, str]] = []

    def git(self, *args: str) -> str:
        return subprocess.run(["git", "-C", str(self.app), *args], check=True, capture_output=True, text=True).stdout

    def run_command(self, cmd: list[str], cwd: Path, env: dict[str, str] | None = None, secret: str = "") -> None:
        """Stands in for pnpm: a lock file with the pin of its package.json, a build with the pin it was made from."""
        self.ran.append((cwd.name, " ".join(cmd[1:])))
        pin = "v0.23.2" if "#v0.23.2&" in (cwd / "package.json").read_text(encoding="utf-8") else "v0.23.1"
        if cmd[1] == "install":
            (cwd / "pnpm-lock.yaml").write_text(pin + "\n", encoding="utf-8", newline="")
            if "--lockfile-only" not in cmd:
                (cwd / "node_modules").mkdir(exist_ok=True)
        elif cmd[1] == "build":
            self.assertTrue((cwd / "node_modules").is_dir(), "a build needs the install")
            (cwd.parent / "dashboard" / "app.js").write_text(f"built with {pin}\n", encoding="utf-8", newline="")
            (cwd.parent / "dashboard" / "new.js").write_text("new\n", encoding="utf-8", newline="")
            (cwd.parent / "dashboard" / "gone.js").unlink()

    def bump(self, tag: str = "v0.23.2") -> tuple[bool, str]:
        def run(cmd: list[str], cwd: Path, env: dict[str, str] | None = None, secret: str = "") -> None:
            if cmd[0] == "pnpm":
                self.run_command(cmd, cwd, env, secret)

        with mock.patch.object(bump, "run", run), mock.patch.object(bump, "gh_token", return_value="t0ken"), \
                mock.patch.object(bump.shutil, "which", return_value="pnpm"), \
                mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            done = bump.bump_app("ai-desktop", self.tmp, tag, NEW_SHA, self.args)
        return done, out.getvalue()

    def assert_one_commit_with_all_of_it(self) -> None:
        self.assertEqual(self.git("status", "--porcelain").strip(), "")
        self.assertEqual(
            sorted(self.git("show", "--name-status", "--no-renames", "--format=", "HEAD").split("\n")[:-1]),
            sorted(["M\t.github/workflows/rolling.yml", "M\ttools/release-kit.pin", "M\tui/package.json",
                    "M\tui/pnpm-lock.yaml", "M\te2e/package.json", "M\te2e/pnpm-lock.yaml", "M\tdashboard/app.js",
                    "A\tdashboard/new.js", "D\tdashboard/gone.js"]))
        for file in ("ui/package.json", "e2e/package.json", "tools/release-kit.pin", "ui/pnpm-lock.yaml",
                     "e2e/pnpm-lock.yaml", "dashboard/app.js"):
            text = self.git("show", f"HEAD:{file}")
            self.assertIn("v0.23.2", text, file)
            self.assertNotIn("v0.23.1", text, file)

    def test_pins_locks_and_the_build_go_into_one_commit(self) -> None:
        done, out = self.bump()
        self.assertTrue(done, out)
        self.assert_one_commit_with_all_of_it()
        self.assertEqual(self.ran, [("ui", "install"), ("e2e", "install"), ("ui", "build"), ("ui", "test")])

    def test_in_a_worktree_only_the_page_that_is_built_is_installed(self) -> None:
        self.args.worktree = True
        done, out = self.bump()
        self.assertTrue(done, out)
        self.assert_one_commit_with_all_of_it()
        self.assertEqual(
            self.ran, [("ui", "install"), ("e2e", "install --lockfile-only"), ("ui", "build"), ("ui", "test")])

    def test_a_page_ahead_of_the_release_kit_is_not_lowered(self) -> None:
        for sub in ("ui", "e2e"):
            (self.app / sub / "package.json").write_text(PACKAGE.replace("v0.23.1", "v0.23.3"), encoding="utf-8", newline="")
        self.git("commit", "-q", "-am", "the page is ahead")
        done, out = self.bump()
        self.assertFalse(done)
        self.assertIn("the clone pins v0.23.3", out)
        self.assertEqual(self.ran, [])

    def test_a_page_without_a_pin_is_a_problem_not_a_silent_skip(self) -> None:
        (self.app / "e2e" / "package.json").write_text("{}\n", encoding="utf-8", newline="")
        _, problems = bump.plan(self.app, "kit", "v0.23.2", NEW_SHA)
        self.assertEqual(problems, [f"{self.app / 'e2e' / 'package.json'}: no pin of appkit found in it"])

    def test_uncommitted_work_in_the_build_skips_the_app(self) -> None:
        (self.app / "dashboard" / "app.js").write_text("work of another session\n", encoding="utf-8", newline="")
        done, out = self.bump()
        self.assertFalse(done)
        self.assertIn("dashboard/app.js", out)
        self.assertEqual(self.ran, [])


class DowngradeTest(unittest.TestCase):
    """A bump never lowers a pin: neither below the clone's own nor below the one its upstream already has."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.args = type("Args", (), {"dry_run": False, "commit": True, "no_lock": False})()

    def git(self, app: Path, *args: str) -> str:
        res = subprocess.run(["git", "-C", str(app), "-c", "user.name=t", "-c", "user.email=t@t", *args],
                             check=True, capture_output=True, text=True)
        return res.stdout

    def repo(self, name: str, full: bool) -> Path:
        app = make_app(self.tmp, name, full)
        self.git(app, "init", "-q")
        self.git(app, "config", "user.name", "t")
        self.git(app, "config", "user.email", "t@t")
        self.git(app, "add", ".")
        self.git(app, "commit", "-q", "-m", "start")
        return app

    def bump_on_origin(self, app: Path, tag: str) -> None:
        """origin of `app` gets a commit (from another clone) that pins `tag`; the clone stays behind."""
        origin = self.tmp / f"{app.name}.git"
        self.git(self.tmp, "clone", "-q", "--bare", str(app), str(origin))
        self.git(app, "remote", "add", "origin", str(origin))
        self.git(app, "fetch", "-q", "origin")
        branch = self.git(app, "symbolic-ref", "--short", "HEAD").strip()
        self.git(app, "branch", "-q", f"--set-upstream-to=origin/{branch}")
        other = self.tmp / f"{app.name}-other"
        self.git(self.tmp, "clone", "-q", str(origin), str(other))
        for path in [other / "Cargo.toml", other / "tools" / "release-kit.pin"]:
            if path.is_file():
                path.write_text(path.read_text(encoding="utf-8").replace("v0.23.1", tag), encoding="utf-8", newline="")
        (other / "README.md").write_text("pushed by another session\n", encoding="utf-8")
        self.git(other, "add", "-A")
        self.git(other, "commit", "-q", "-m", f"pin {tag}")
        self.git(other, "push", "-q", "origin", "HEAD")

    def test_a_clone_that_pins_a_newer_tag_is_skipped_untouched(self) -> None:
        app = self.repo("hub-desktop", full=True)
        with mock.patch.object(bump, "run") as run, mock.patch.object(bump, "refresh_locks") as refresh:
            self.assertFalse(bump.bump_app("hub-desktop", self.tmp, "v0.23.0", NEW_SHA, self.args))
        run.assert_not_called()
        refresh.assert_not_called()
        self.assertIn('tag = "v0.23.1"', (app / "Cargo.toml").read_text())
        self.assertEqual(self.git(app, "status", "--porcelain").strip(), "")
        self.assertEqual(len(self.git(app, "log", "--oneline").splitlines()), 1)

    def test_a_dry_run_says_it_would_lower(self) -> None:
        self.repo("ai-desktop", full=False)
        self.args.dry_run = True
        with mock.patch("sys.stdout", new_callable=__import__("io").StringIO) as out:
            self.assertFalse(bump.bump_app("ai-desktop", self.tmp, "v0.23.0", NEW_SHA, self.args))
        self.assertIn("would lower the pin to v0.23.0 (the clone pins v0.23.1)", out.getvalue())

    def test_allow_downgrade_lowers_it_on_purpose(self) -> None:
        app = self.repo("ai-desktop", full=False)
        self.args.allow_downgrade = True
        with mock.patch.object(bump, "run"):
            self.assertTrue(bump.bump_app("ai-desktop", self.tmp, "v0.23.0", NEW_SHA, self.args))
        self.assertIn("tag = v0.23.0", (app / "tools" / "release-kit.pin").read_text())

    def test_an_upstream_that_pins_a_newer_tag_stops_the_bump(self) -> None:
        # the clone is behind (v0.23.1), origin already has v0.24.0: a bump to v0.23.2 would lower origin's pin
        app = self.repo("hub-desktop", full=True)
        self.bump_on_origin(app, "v0.24.0")
        with mock.patch.object(bump, "run") as run, mock.patch.object(bump, "refresh_locks"):
            self.assertFalse(bump.bump_app("hub-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        run.assert_not_called()
        self.assertIn('tag = "v0.23.1"', (app / "Cargo.toml").read_text(), "nothing written")

    def test_origin_main_is_compared_also_when_the_clone_tracks_another_branch(self) -> None:
        app = self.repo("ai-desktop", full=False)
        self.git(app, "branch", "-q", "-M", "main")
        self.bump_on_origin(app, "v0.24.0")  # origin/main pins v0.24.0
        self.git(app, "switch", "-q", "-c", "feature")
        self.git(app, "push", "-q", "origin", "feature")
        self.git(app, "branch", "-q", "--set-upstream-to=origin/feature")  # its upstream still pins v0.23.1
        with mock.patch.object(bump, "run") as run, \
                mock.patch("sys.stdout", new_callable=__import__("io").StringIO) as out:
            self.assertFalse(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        run.assert_not_called()
        self.assertIn("origin/main pins v0.24.0", out.getvalue())

    def test_an_upstream_behind_or_level_does_not_stop_it(self) -> None:
        app = self.repo("ai-desktop", full=False)
        self.bump_on_origin(app, "v0.23.1")  # nothing to replace: origin's commit is the same pin
        with mock.patch.object(bump, "run"):
            self.assertTrue(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))

    def test_the_worktree_bump_checks_the_upstream_too(self) -> None:
        app = self.repo("ai-desktop", full=False)
        self.bump_on_origin(app, "v0.24.0")
        self.args.worktree = True
        with mock.patch.object(bump, "run") as run:
            self.assertFalse(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        run.assert_not_called()
        self.assertEqual(self.git(app, "branch", "--list", "bump/*").strip(), "", "no bump branch either")


class WorktreeTest(unittest.TestCase):
    """--worktree:the bump is made from HEAD in a throw-away worktree; another session's uncommitted work neither
    skips the app nor reaches the commit or the lock refresh."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.args = type("Args", (), {"dry_run": False, "commit": True, "no_lock": False, "worktree": True})()

    def git(self, app: Path, *args: str) -> str:
        res = subprocess.run(["git", "-C", str(app), "-c", "user.name=t", "-c", "user.email=t@t", *args],
                             check=True, capture_output=True, text=True)
        return res.stdout

    def repo(self, name: str, full: bool) -> Path:
        app = make_app(self.tmp, name, full)
        if full:
            (app / "Cargo.lock").write_text("version = 4\n", encoding="utf-8", newline="")
            (app / "crates" / "hub").mkdir(parents=True)
            (app / "crates" / "hub" / "Cargo.toml").write_text("[package]\nname = \"hub\"\n", encoding="utf-8")
        self.git(app, "init", "-q")
        self.git(app, "config", "user.name", "t")
        self.git(app, "config", "user.email", "t@t")
        self.git(app, "add", ".")
        self.git(app, "commit", "-q", "-m", "start")
        return app

    def worktrees(self, app: Path) -> int:
        return sum(1 for line in self.git(app, "worktree", "list", "--porcelain").splitlines() if line.startswith("worktree "))

    def test_foreign_work_elsewhere_stays_out_of_the_lock_refresh_and_the_commit(self) -> None:
        app = self.repo("tasks-desktop", full=True)
        member = app / "crates" / "hub" / "Cargo.toml"
        member.write_text("[package]\nname = \"hub\"\n[dependencies]\nnew-dep = \"1\"\n", encoding="utf-8")
        (app / "notes.txt").write_text("someone else's\n", encoding="utf-8")
        seen = {}

        def refresh(target: Path, page: bool = True, lockfile_only: bool = False) -> None:
            seen["target"], seen["lockfile_only"] = target, lockfile_only
            seen["member"] = (target / "crates" / "hub" / "Cargo.toml").read_text(encoding="utf-8")
            (target / "Cargo.lock").write_text("version = 4\n# refreshed\n", encoding="utf-8")

        with mock.patch.object(bump, "run"), mock.patch.object(bump, "refresh_locks", side_effect=refresh):
            self.assertTrue(bump.bump_app("tasks-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertNotEqual(Path(seen["target"]).resolve(), app.resolve(), "the refresh ran in a worktree")
        self.assertTrue(seen["lockfile_only"], "pnpm writes the lock only there")
        self.assertNotIn("new-dep", seen["member"], "the refresh saw HEAD's manifests, not the uncommitted one")
        self.assertEqual(len(self.git(app, "log", "--oneline").splitlines()), 2, "the bump is the clone's HEAD now")
        shown = self.git(app, "show", "--name-only", "--format=", "HEAD").split()
        self.assertIn("Cargo.toml", shown)
        self.assertIn("Cargo.lock", shown)
        self.assertNotIn("crates/hub/Cargo.toml", shown)
        self.assertIn('tag = "v0.23.2"', (app / "Cargo.toml").read_text(), "the fast-forward updated the tree")
        self.assertIn("new-dep", member.read_text(), "the foreign change is still there")
        status = self.git(app, "status", "--porcelain")
        self.assertIn("crates/hub/Cargo.toml", status)
        self.assertIn("notes.txt", status)
        self.assertEqual(self.worktrees(app), 1, "the worktree is gone")

    def test_foreign_work_in_a_bumped_file_leaves_the_commit_on_a_branch(self) -> None:
        app = self.repo("ai-desktop", full=False)
        mine = app / ".github" / "workflows" / "rolling.yml"
        mine.write_text(WORKFLOW + "# someone else's work\n", encoding="utf-8", newline="")
        with mock.patch.object(bump, "run"):
            self.assertFalse(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertEqual(len(self.git(app, "log", "--oneline").splitlines()), 1, "the branch did not move")
        self.assertEqual(mine.read_text(), WORKFLOW + "# someone else's work\n", "the foreign change is untouched")
        kept = self.git(app, "show", "bump/appkit-v0.23.2:tools/release-kit.pin")
        self.assertIn(NEW_SHA, kept, "the bump waits on its branch")
        self.assertEqual(self.worktrees(app), 1)

    def test_a_dry_run_in_a_worktree_changes_nothing(self) -> None:
        app = self.repo("ai-desktop", full=False)
        self.args.dry_run = True
        with mock.patch.object(bump, "run") as run:
            self.assertTrue(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        run.assert_not_called()
        self.assertEqual(len(self.git(app, "log", "--oneline").splitlines()), 1)
        self.assertEqual(self.git(app, "branch", "--list", "bump/*").strip(), "")
        self.assertEqual(self.worktrees(app), 1)

    def behind(self, name: str) -> tuple[Path, str]:
        """A clone of `name` whose main is one commit behind its origin; returns the clone and origin's tip."""
        app = self.repo(name, full=False)
        origin = self.tmp / f"{name}.git"
        self.git(self.tmp, "clone", "-q", "--bare", str(app), str(origin))
        self.git(app, "remote", "add", "origin", str(origin))
        self.git(app, "fetch", "-q", "origin")
        self.git(app, "branch", "-q", f"--set-upstream-to=origin/{self.branch(app)}")
        other = self.tmp / f"{name}-other"
        self.git(self.tmp, "clone", "-q", str(origin), str(other))
        (other / "README.md").write_text("pushed by another machine\n", encoding="utf-8")
        self.git(other, "add", "README.md")
        self.git(other, "commit", "-q", "-m", "elsewhere")
        self.git(other, "push", "-q", "origin", "HEAD")
        return app, self.git(other, "rev-parse", "HEAD").strip()

    def branch(self, app: Path) -> str:
        return self.git(app, "symbolic-ref", "--short", "HEAD").strip()

    def test_a_clean_clone_behind_its_upstream_is_fast_forwarded_before_the_bump(self) -> None:
        app, tip = self.behind("ai-desktop")
        with mock.patch.object(bump, "run"):
            self.assertTrue(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertEqual(self.git(app, "rev-parse", "HEAD~1").strip(), tip, "the bump sits on origin's tip")
        self.assertIn(NEW_SHA, (app / "tools" / "release-kit.pin").read_text())
        self.assertEqual(self.git(app, "branch", "--list", "bump/*").strip(), "")
        self.assertEqual(self.worktrees(app), 1)

    def test_a_dirty_clone_behind_its_upstream_keeps_its_branch_and_gets_the_bump_on_origin(self) -> None:
        app, tip = self.behind("ai-desktop")
        old = self.git(app, "rev-parse", "HEAD").strip()
        (app / "notes.txt").write_text("someone else's\n", encoding="utf-8")
        with mock.patch.object(bump, "run"):
            self.assertFalse(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertEqual(self.git(app, "rev-parse", "HEAD").strip(), old, "the clone's branch did not move")
        self.assertEqual(self.git(app, "rev-parse", "bump/appkit-v0.23.2~1").strip(), tip,
                         "the bump is built on origin's tip, not on the old local main")
        self.assertTrue((app / "notes.txt").exists())
        self.assertEqual(self.worktrees(app), 1)

    def test_a_clone_diverged_from_its_upstream_gets_the_bump_on_origin(self) -> None:
        app, tip = self.behind("ai-desktop")
        (app / "local.txt").write_text("not pushed\n", encoding="utf-8")
        self.git(app, "add", "local.txt")
        self.git(app, "commit", "-q", "-m", "local only")
        mine = self.git(app, "rev-parse", "HEAD").strip()
        with mock.patch.object(bump, "run"):
            self.assertFalse(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertEqual(self.git(app, "rev-parse", "HEAD").strip(), mine)
        self.assertEqual(self.git(app, "rev-parse", "bump/appkit-v0.23.2~1").strip(), tip)
        self.assertEqual(self.worktrees(app), 1)

    def test_a_clone_ahead_of_its_upstream_bumps_on_its_head(self) -> None:
        app = self.repo("ai-desktop", full=False)
        origin = self.tmp / "ai-desktop.git"
        self.git(self.tmp, "clone", "-q", "--bare", str(app), str(origin))
        self.git(app, "remote", "add", "origin", str(origin))
        self.git(app, "fetch", "-q", "origin")
        self.git(app, "branch", "-q", f"--set-upstream-to=origin/{self.branch(app)}")
        (app / "local.txt").write_text("not pushed\n", encoding="utf-8")
        self.git(app, "add", "local.txt")
        self.git(app, "commit", "-q", "-m", "local only")
        mine = self.git(app, "rev-parse", "HEAD").strip()
        with mock.patch.object(bump, "run"):
            self.assertTrue(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertEqual(self.git(app, "rev-parse", "HEAD~1").strip(), mine)

    def by_hand_output(self, upstream_pin: str) -> str:
        """What a --worktree dry run to v0.24.0 prints for a clone (pin v0.23.1) one commit behind an upstream that
        pins `upstream_pin`, with one note by hand for v0.24.0."""
        app, _ = self.behind("ai-desktop")
        other = self.tmp / "ai-desktop-other"
        (other / "tools" / "release-kit.pin").write_text(PIN.replace("v0.23.1", upstream_pin), encoding="utf-8",
                                                        newline="")
        self.git(other, "add", "tools/release-kit.pin")
        self.git(other, "commit", "-q", "-m", f"chore(appkit): {upstream_pin}")
        self.git(other, "push", "-q", "origin", "HEAD")
        self.args.dry_run = True
        out = io.StringIO()
        with mock.patch.object(bump, "run"), mock.patch.object(bump, "BY_HAND", [("v0.24.0", ("kit",), "a note")]), \
                contextlib.redirect_stdout(out):
            self.assertTrue(bump.bump_app("ai-desktop", self.tmp, "v0.24.0", NEW_SHA, self.args))
        self.assertIn("v0.23.1", (app / "tools" / "release-kit.pin").read_text(), "the clone's files are behind")
        return out.getvalue()

    def test_the_notes_by_hand_follow_the_pin_the_bump_is_built_on_not_the_stale_clone(self) -> None:
        self.assertNotIn("by hand", self.by_hand_output("v0.24.0"), "the upstream has the step of v0.24.0 already")

    def test_the_notes_by_hand_are_named_when_the_base_still_needs_them(self) -> None:
        self.assertIn("by hand, not part of the bump commit: v0.24.0: a note", self.by_hand_output("v0.23.2"))

    def test_a_failing_pin_check_commits_nothing_anywhere(self) -> None:
        app = self.repo("ai-desktop", full=False)
        with mock.patch.object(bump, "run", side_effect=RuntimeError("pins differ")):
            self.assertFalse(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertEqual(len(self.git(app, "log", "--oneline").splitlines()), 1)
        self.assertEqual(self.git(app, "branch", "--list", "bump/*").strip(), "")
        self.assertEqual(self.git(app, "status", "--porcelain").strip(), "")
        self.assertEqual(self.worktrees(app), 1)


LOCK = (
    'version = 4\n\n'
    '[[package]]\nname = "ctutils"\nversion = "0.4.6"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n\n'
    '[[package]]\nname = "appkit-hub"\nversion = "0.0.0"\nsource = "git+https://github.com/WKDSteve/appkit?tag=v0.42.0#0bbb"\n\n'
    '[[package]]\nname = "serde"\nversion = "1.0.1"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n\n'
    '[[package]]\nname = "serde"\nversion = "1.0.2"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n'
)
# A stand-in for an app's tools/check-lock-age.py: prints what the next answer in answers.txt says, exits with its code.
FAKE_CHECK = (
    "import sys\nfrom pathlib import Path\n"
    "f = Path(__file__).with_name('answers.txt')\n"
    "lines = f.read_text().split('\\n---\\n')\n"
    "code, _, out = lines[0].partition('\\n')\n"
    "f.write_text('\\n---\\n'.join(lines[1:]) if len(lines) > 1 else lines[0])\n"
    "print(out)\nsys.exit(int(code))\n"
)
YOUNG_OUT = "1\n111 registry crates checked, minimum age 7 days\n  too young: ctutils 0.4.8 (5.9 days)"
CLEAN_OUT = "0\n111 registry crates checked, minimum age 7 days"


def give_check(app: Path, *answers: str) -> None:
    """Put the stand-in check into the app, answering one run after the other."""
    (app / "tools" / "check-lock-age.py").write_text(FAKE_CHECK, encoding="utf-8")
    (app / "tools" / "answers.txt").write_text("\n---\n".join(answers), encoding="utf-8")



class NestedTest(unittest.TestCase):
    """A Cargo project of its own inside an app (testing-desktop's `mobile/`) moves with the app: its Cargo.toml, only
    the appkit crates of its lock, the app's pin check against that lock, and the lock in the commit."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.args = type("Args", (), {"dry_run": False, "commit": True, "no_lock": False})()

    def git(self, app: Path, *args: str) -> str:
        res = subprocess.run(["git", "-C", str(app), "-c", "user.name=t", "-c", "user.email=t@t", *args],
                             check=True, capture_output=True, text=True)
        return res.stdout

    def test_the_plan_moves_the_nested_cargo_toml_and_a_missing_one_is_no_problem(self) -> None:
        app = make_app(self.tmp, "testing-desktop", full=True)
        add_mobile(app)
        changes, problems = bump.plan(app, "full", "v0.23.2", NEW_SHA)
        self.assertEqual(problems, [])
        self.assertIn(app / "mobile" / "Cargo.toml", changes)
        self.assertIn('tag = "v0.23.2"', changes[app / "mobile" / "Cargo.toml"])
        other = make_app(self.tmp, "tasks-desktop", full=True)
        self.assertEqual(bump.plan(other, "full", "v0.23.2", NEW_SHA)[1], [])

    def test_the_appkit_crates_of_a_lock_are_named(self) -> None:
        self.assertEqual(bump.appkit_packages(MOBILE_LOCK), ["appkit-mobile", "tauri-plugin-appkit"])

    def test_the_refresh_updates_only_the_appkit_crates_of_the_nested_lock(self) -> None:
        app = make_app(self.tmp, "testing-desktop", full=True)
        add_mobile(app)
        with mock.patch.object(bump, "run") as run:
            bump.refresh_locks(app, page=False)
        calls = [c.args[0] for c in run.call_args_list]
        self.assertEqual(calls, [
            ["cargo", "update", "-p", "appkit-hub"],
            ["cargo", "update", "--manifest-path", str(Path("mobile") / "Cargo.toml"),
             "-p", "appkit-mobile", "-p", "tauri-plugin-appkit"],
        ])

    def test_the_bump_checks_and_commits_the_nested_lock(self) -> None:
        app = make_app(self.tmp, "testing-desktop", full=True)
        add_mobile(app)
        (app / "Cargo.lock").write_text("version = 4\n", encoding="utf-8", newline="")
        self.git(app, "init", "-q")
        self.git(app, "add", ".")
        self.git(app, "commit", "-q", "-m", "start")

        def refresh(target: Path, page: bool = True) -> None:
            lock = target / "mobile" / "Cargo.lock"
            lock.write_text(bump.read_exact(lock).replace("v0.23.1", "v0.23.2"), encoding="utf-8", newline="")

        with mock.patch.object(bump, "run") as run, mock.patch.object(bump, "refresh_locks", side_effect=refresh), \
                mock.patch.object(bump, "settle_lock_age"):
            self.assertTrue(bump.bump_app("testing-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        checks = [c.args[0][1:] for c in run.call_args_list]
        self.assertIn([str(Path("tools") / "check-appkit-pin.py"), "--lock", str(Path("mobile") / "Cargo.lock")],
                      checks)
        self.assertEqual(self.git(app, "status", "--porcelain").strip(), "", "the nested lock is in the commit")
        self.assertIn("v0.23.2", (app / "mobile" / "Cargo.lock").read_text(encoding="utf-8"))


class LockAgeTest(unittest.TestCase):
    """The bump runs the app's own lock-age check: a crate that came in too young is named, and can be held back."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.app = make_app(self.tmp, "rules-desktop", full=True)
        self.lock = self.tmp / "appkit.lock"
        self.lock.write_text(LOCK, encoding="utf-8")

    def test_the_lines_of_the_check_are_read(self) -> None:
        out = "3 checked\n  too young: ctutils 0.4.8 (5.9 days)\n  too young: hybrid-array 0.4.1 (0.5 days)\n"
        self.assertEqual(bump.young_crates(out), [("ctutils", "0.4.8"), ("hybrid-array", "0.4.1")])
        self.assertEqual(bump.young_crates("3 checked, minimum age 7 days\n"), [])

    def test_the_version_to_go_back_to_is_the_one_of_appkit(self) -> None:
        self.assertEqual(bump.hold_back_version(LOCK, "ctutils", "0.4.8"), "0.4.6")
        # appkit does not have it, has it only at the young version, or at two others: no guess
        self.assertIsNone(bump.hold_back_version(LOCK, "hybrid-array", "0.4.1"))
        self.assertIsNone(bump.hold_back_version(LOCK, "ctutils", "0.4.6"))
        self.assertIsNone(bump.hold_back_version(LOCK, "serde", "1.0.3"))
        # a crate from git is not one of the registry
        self.assertEqual(bump.registry_versions(LOCK, "appkit-hub"), [])

    def test_an_app_without_the_check_is_not_checked(self) -> None:
        self.assertIsNone(bump.check_lock_age(self.app, 7))

    def test_the_check_of_the_app_runs_and_its_answer_is_read(self) -> None:
        give_check(self.app, YOUNG_OUT, CLEAN_OUT)
        self.assertEqual(bump.check_lock_age(self.app, 7), [("ctutils", "0.4.8")])
        self.assertEqual(bump.check_lock_age(self.app, 7), [])

    def test_the_lock_of_a_workspace_below_the_app_is_handed_to_its_check(self) -> None:
        # streamtap keeps its lock in desktop/ and its CI passes it; the check run from the root found no Cargo.lock.
        (self.app / "tools" / "check-lock-age.py").write_text(
            "import pathlib, sys\n"
            "pathlib.Path(__file__).with_name('argv.txt').write_text(' '.join(sys.argv[1:]))\n"
            "print('3 checked')\n",
            encoding="utf-8",
        )
        desktop = self.app / "desktop"
        desktop.mkdir()
        self.assertEqual(bump.check_lock_age(self.app, 7, desktop / "Cargo.lock"), [])
        argv = (self.app / "tools" / "argv.txt").read_text(encoding="utf-8")
        self.assertEqual(argv, "--min-days 7 --lock desktop/Cargo.lock")
        # the lock at the root needs no word: the check reads it by default
        self.assertEqual(bump.check_lock_age(self.app, 7, self.app / "Cargo.lock"), [])
        self.assertEqual((self.app / "tools" / "argv.txt").read_text(encoding="utf-8"), "--min-days 7")

    def test_hold_back_moves_the_crate_in_the_workspace_of_the_lock(self) -> None:
        give_check(self.app, YOUNG_OUT, CLEAN_OUT)
        desktop = self.app / "desktop"
        desktop.mkdir()
        with mock.patch.object(bump, "run") as run:
            bump.settle_lock_age(self.app, 7, True, self.lock, desktop / "Cargo.lock")
        run.assert_called_once_with(["cargo", "update", "-p", "ctutils@0.4.8", "--precise", "0.4.6"], desktop)

    def test_a_check_that_cannot_ask_crates_io_is_an_error_not_a_pass(self) -> None:
        give_check(self.app, "2\ncannot check ctutils 0.4.8: timed out")
        with self.assertRaisesRegex(RuntimeError, "timed out"):
            bump.check_lock_age(self.app, 7)

    def test_a_young_crate_fails_and_says_how_to_hold_it_back(self) -> None:
        give_check(self.app, YOUNG_OUT)
        with mock.patch.object(bump, "run") as run:
            with self.assertRaisesRegex(RuntimeError, r"ctutils 0\.4\.8.*--hold-back"):
                bump.settle_lock_age(self.app, 7, False, self.lock)
        run.assert_not_called()

    def test_hold_back_puts_the_crate_to_the_version_of_appkit_and_checks_again(self) -> None:
        give_check(self.app, YOUNG_OUT, CLEAN_OUT)
        with mock.patch.object(bump, "run") as run:
            bump.settle_lock_age(self.app, 7, True, self.lock)
        run.assert_called_once_with(["cargo", "update", "-p", "ctutils@0.4.8", "--precise", "0.4.6"], self.app)

    def test_hold_back_without_a_version_of_appkit_still_fails(self) -> None:
        give_check(self.app, YOUNG_OUT, YOUNG_OUT)
        self.lock.write_text("version = 4\n", encoding="utf-8")
        with mock.patch.object(bump, "run") as run:
            with self.assertRaisesRegex(RuntimeError, "ctutils 0.4.8"):
                bump.settle_lock_age(self.app, 7, True, self.lock)
        run.assert_not_called()

    def test_a_bump_that_leaves_a_young_crate_is_not_done_and_commits_nothing(self) -> None:
        give_check(self.app, YOUNG_OUT)
        for cmd in (["init", "-q"], ["add", "."], ["commit", "-q", "-m", "start"]):
            subprocess.run(["git", "-C", str(self.app), "-c", "user.name=t", "-c", "user.email=t@t", *cmd],
                           check=True, capture_output=True)
        args = type("Args", (), {"dry_run": False, "commit": True, "no_lock": False, "hold_back": False,
                                 "min_days": 7, "appkit_lock": self.lock})()
        with mock.patch.object(bump, "run"), mock.patch.object(bump, "refresh_locks"):
            self.assertFalse(bump.bump_app("rules-desktop", self.tmp, "v0.23.2", NEW_SHA, args))
        log = subprocess.run(["git", "-C", str(self.app), "log", "--oneline"], capture_output=True, text=True).stdout
        self.assertEqual(len(log.splitlines()), 1, "nothing was committed")

    def test_no_lock_skips_the_check_with_the_refresh(self) -> None:
        give_check(self.app, "2\nmust not run")
        for cmd in (["init", "-q"], ["add", "."], ["commit", "-q", "-m", "start"]):
            subprocess.run(["git", "-C", str(self.app), "-c", "user.name=t", "-c", "user.email=t@t", *cmd],
                           check=True, capture_output=True)
        args = type("Args", (), {"dry_run": False, "commit": False, "no_lock": True})()
        with mock.patch.object(bump, "run"):
            self.assertTrue(bump.bump_app("rules-desktop", self.tmp, "v0.23.2", NEW_SHA, args))


class ByHandTest(unittest.TestCase):
    NOTES = [("v0.24.0", ("full",), "a window program"), ("v0.30.0", ("full", "kit"), "later")]

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="bump-by-hand-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)

    def notes(self, app: Path, mode: str, tag: str) -> list[str]:
        with mock.patch.object(bump, "BY_HAND", self.NOTES):
            return bump.by_hand(app, mode, tag)

    def test_the_notes_after_the_pin_up_to_the_tag_for_the_mode(self) -> None:
        full = make_app(self.tmp, "tasks-desktop", full=True)  # Cargo.toml holds v0.23.1
        self.assertEqual(self.notes(full, "full", "v0.23.2"), [])
        self.assertEqual(self.notes(full, "full", "v0.24.0"), ["v0.24.0: a window program"])
        self.assertEqual(self.notes(full, "full", "v0.30.0"), ["v0.24.0: a window program", "v0.30.0: later"])
        cargo = make_cargo_app(self.tmp, "pult")
        self.assertEqual(self.notes(cargo, "cargo", "v0.30.0"), [], "a mode that is not listed")

    def test_an_app_past_the_tag_or_without_a_pin_gets_none(self) -> None:
        app = make_app(self.tmp, "rules-desktop", full=True)
        cargo = app / "Cargo.toml"
        cargo.write_text(CARGO.replace("v0.23.1", "v0.24.0"), encoding="utf-8", newline="")
        self.assertEqual(self.notes(app, "full", "v0.24.1"), [])
        cargo.unlink()
        self.assertEqual(self.notes(app, "full", "v0.24.1"), [])

    def test_a_kit_app_reads_its_pin_file(self) -> None:
        app = make_app(self.tmp, "docmap-desktop", full=False)
        self.assertEqual(bump.pinned_tag(app, "kit"), "v0.23.1")
        self.assertEqual(self.notes(app, "kit", "v0.30.0"), ["v0.30.0: later"])

    def test_a_core_app_gets_the_notes_of_its_crate(self) -> None:
        """docmap-desktop starts its children through appkit_core::child: the note of watcher_main is its, read from the
        tag of appkit-core in src-tauri/Cargo.toml (not from release-kit.pin, which may be newer)."""
        app = make_core_app(self.tmp)
        (app / "src-tauri" / "Cargo.toml").write_text(CORE_CARGO.replace("v0.23.1", "v0.59.0"), encoding="utf-8")
        notes = bump.by_hand(app, "core", "v0.92.2")
        self.assertTrue(any(n.startswith("v0.64.0:") and "watcher_main" in n for n in notes), notes)
        self.assertFalse(any(n.startswith(("v0.56.0:", "v0.68.0:", "v0.81.0:")) for n in notes), "hub notes: " + str(notes))

    def test_every_app_with_a_hub_is_told_of_the_lock_of_the_start(self) -> None:
        """Nothing fails to build without it, so the note is all an app hears of it; docmap-desktop has no hub."""
        def told(app: Path, mode: str) -> bool:
            return any(n.startswith("v0.118.0:") and "start_lock" in n for n in bump.by_hand(app, mode, "v0.118.0"))

        self.assertTrue(told(make_app(self.tmp, "rules-desktop", full=True), "full"))
        self.assertTrue(told(make_cargo_app(self.tmp, "pult"), "cargo"))
        self.assertFalse(told(make_core_app(self.tmp), "core"))

    def test_the_notes_of_the_kit_name_real_tags(self) -> None:
        for note_tag, modes, text in bump.BY_HAND:
            self.assertTrue(bump.TAG.match(note_tag), note_tag)
            self.assertTrue(set(modes) <= set(bump.APPS.values()), modes)
            self.assertTrue(text)


class TagTest(unittest.TestCase):
    def test_only_vxyz_is_a_tag(self) -> None:
        for good in ("v0.23.2", "v1.0.0"):
            self.assertTrue(bump.TAG.match(good), good)
        for bad in ("0.23.2", "v0.23", "v0.23.2-rc1", "main", "v0.23.2 "):
            self.assertFalse(bump.TAG.match(bad), bad)

    def test_hub_desktop_is_a_full_app(self) -> None:
        self.assertEqual(bump.APPS["hub-desktop"], "full")

    def test_testing_desktop_is_a_full_app(self) -> None:
        self.assertEqual(bump.APPS["testing-desktop"], "full")

    def test_the_cli_refuses_a_bad_tag_and_an_unknown_app(self) -> None:
        self.assertEqual(bump.main(["main"]), 2)
        self.assertEqual(bump.main(["v0.23.2", "--apps", "nope"]), 2)


def drift_lock(windows_sys: str, tag: str = "v0.23.1", sha: str = OLD_SHA, second: bool = False) -> str:
    """A Cargo.lock with appkit-hub at `tag` and tempfile depending on windows-sys `windows_sys`; `second` puts a
    second windows-sys in (then every edge to it names its version, as cargo writes it)."""
    held = ["0.52.0", "0.61.2"] if second else [windows_sys]
    edge = f'"windows-sys {windows_sys}"' if second else '"windows-sys"'
    text = (
        "version = 4\n\n"
        "[[package]]\n"
        'name = "appkit-hub"\n'
        'version = "0.0.0"\n'
        f'source = "git+https://github.com/WKDSteve/appkit?tag={tag}#{sha}"\n'
        "dependencies = [\n"
        ' "tempfile",\n'
        "]\n\n"
        "[[package]]\n"
        'name = "tempfile"\n'
        'version = "3.27.0"\n'
        'source = "registry+https://github.com/rust-lang/crates.io-index"\n'
        "dependencies = [\n"
        f" {edge},\n"
        "]\n"
    )
    for version in held:
        text += ("\n[[package]]\n"
                 'name = "windows-sys"\n'
                 f'version = "{version}"\n'
                 'source = "registry+https://github.com/rust-lang/crates.io-index"\n')
    return text


class NeverTakeTest(unittest.TestCase):
    """A tag docs/RELEASING.md lists as wrong is refused; the list there is the only one."""

    LIST = (
        "4. **A tag is never moved.**\n   It stays, and is listed here; an app never takes it:\n"
        "   - `v0.1.0` and `v0.1.1`: held back too much. v0.1.0 left out\n"
        "     the popup. Take `v0.1.2` or later.\n"
        "   - `v0.3.0`: another one.\n"
        "5. **Every app** takes `v0.9.0`:\n"
    )

    def test_the_tags_before_the_colon_are_the_wrong_ones(self) -> None:
        found = bump.never_take(self.LIST)
        self.assertEqual(sorted(found), ["v0.1.0", "v0.1.1", "v0.3.0"])
        self.assertEqual(found["v0.1.1"], "held back too much. v0.1.0 left out the popup. Take `v0.1.2` or later.")

    def test_a_list_that_cannot_be_read_is_an_error(self) -> None:
        head = "an app never takes it:\n   - `v0.1.0`: one\n"
        for text in (
            "no list",
            "an app never takes it:\n5. next\n",
            "an app never takes it:\n   - v0.1.0: bare\n",
            "an app never takes it:\n   - `v0.1.0` is bad, take `v0.1.2`\n",
            "an app never takes it:\n   - `v0.1.0` and v0.1.1: the second is bare\n",
            "an app never takes it:\n   - `v0.1.0` to `v0.1.4`: a range\n",
            head + "   * `v0.2.0`: another bullet\n",
            head + "    of it\n   - `v0.2.0`: a line four spaces in\n",
            head + "\tof it\n   - `v0.2.0`: a tab\n",
            head + "     - `v0.1.2` is good\n",
        ):
            with self.subTest(text=text), self.assertRaises(RuntimeError):
                bump.never_take(text)

    def test_an_empty_line_does_not_end_the_list(self) -> None:
        text = "an app never takes it:\n   - `v0.1.0`: one\n\n   - `v0.2.0`: two\n\n5. next\n   - `v0.9.0`: no part of it\n"
        for ends in (text, text.replace("\n", "\r\n")):
            self.assertEqual(sorted(bump.never_take(ends)), ["v0.1.0", "v0.2.0"])

    def test_a_tag_only_origin_lists_is_wrong_too(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            kit = Path(tmp)
            (kit / "docs").mkdir()
            (kit / "docs" / "RELEASING.md").write_text("an app never takes it:\n   - `v0.1.0`: old\n", encoding="utf-8")
            asked: list[tuple[str, ...]] = []

            def git(_repo: Path, *args: str) -> str:
                asked.append(args)
                return "an app never takes it:\n   - `v0.2.0`: new\n" if args[0] == "show" else ""

            with mock.patch.object(bump, "git", git):
                self.assertEqual(bump.wrong_tags(kit), {"v0.1.0": "old", "v0.2.0": "new"})
            self.assertEqual([a[0] for a in asked], ["fetch", "show"], "asked of origin as it is now")

    def test_the_list_of_this_repository_is_read(self) -> None:
        text = (bump.APPKIT / "docs" / "RELEASING.md").read_text(encoding="utf-8")
        found = bump.never_take(text)
        self.assertLessEqual({"v0.113.0", "v0.113.1"}, set(found))
        self.assertNotIn("v0.113.2", found)

    def test_a_wrong_tag_is_refused_before_any_app_is_touched(self) -> None:
        for extra in ([], ["--dry-run"], ["--allow-downgrade"]):
            err = io.StringIO()
            with self.subTest(extra=extra), mock.patch.object(bump, "resolve_tag", return_value=NEW_SHA), \
                    mock.patch.object(bump, "wrong_tags", return_value={"v0.113.1": "why"}), \
                    mock.patch.object(bump, "bump_app") as app, contextlib.redirect_stderr(err), \
                    contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(bump.main(["v0.113.1", "--apps", "pult", *extra]), 2)
                app.assert_not_called()
            self.assertIn("no app takes v0.113.1", err.getvalue())

    def test_another_tag_goes_on(self) -> None:
        with mock.patch.object(bump, "resolve_tag", return_value=NEW_SHA), \
                mock.patch.object(bump, "wrong_tags", return_value={"v0.113.1": "why"}), \
                mock.patch.object(bump, "bump_app", return_value=True) as app, contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(bump.main(["v0.113.2", "--apps", "pult"]), 0)
            app.assert_called_once()


class LockDriftTest(unittest.TestCase):
    """A bump of the kit moves the kit only: an edge of another crate that the lock refresh moved (takt, v0.99.0:
    windows-sys 0.61.2 -> 0.52.0 under tempfile and others) is named, and stops the bump unless it is allowed."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.args = type("Args", (), {"dry_run": False, "commit": True, "no_lock": False})()

    def git(self, app: Path, *args: str) -> str:
        res = subprocess.run(["git", "-C", str(app), "-c", "user.name=t", "-c", "user.email=t@t", *args],
                             check=True, capture_output=True, text=True)
        return res.stdout

    def test_a_moved_edge_outside_appkit_is_named(self) -> None:
        before = drift_lock("0.61.2", second=True)
        after = drift_lock("0.52.0", "v0.23.2", NEW_SHA, second=True)
        self.assertEqual(bump.lock_drift(before, after), ["tempfile 3.27.0: windows-sys 0.61.2 -> 0.52.0"])

    def test_the_kit_itself_and_a_second_version_coming_in_are_no_drift(self) -> None:
        before = drift_lock("0.61.2")
        after = drift_lock("0.61.2", "v0.23.2", NEW_SHA, second=True)
        self.assertEqual(bump.lock_drift(before, after), [])

    def pult(self, after: str) -> Path:
        app = make_cargo_app(self.tmp, "pult")
        (app / "Cargo.lock").write_text(drift_lock("0.61.2", second=True), encoding="utf-8", newline="")
        self.git(app, "init", "-q")
        self.git(app, "add", ".")
        self.git(app, "commit", "-q", "-m", "start")
        self.after = after
        return app

    def refresh(self, target: Path, page: bool = True, **_: object) -> None:
        (target / "Cargo.lock").write_text(self.after, encoding="utf-8", newline="")

    def test_a_worktree_bump_that_moves_a_foreign_edge_commits_nothing_anywhere(self) -> None:
        app = self.pult(drift_lock("0.52.0", "v0.23.2", NEW_SHA, second=True))
        self.git(app, "config", "user.name", "t")
        self.git(app, "config", "user.email", "t@t")
        self.args.worktree = True
        out = io.StringIO()
        with mock.patch.object(bump, "run"), mock.patch.object(bump, "refresh_locks", side_effect=self.refresh), \
                mock.patch.object(bump, "locked_check", return_value="a package is not in the lock"), \
                contextlib.redirect_stdout(out):
            self.assertFalse(bump.bump_app("pult", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertIn("tempfile 3.27.0: windows-sys 0.61.2 -> 0.52.0", out.getvalue())
        self.assertEqual(len(self.git(app, "log", "--oneline", "--all").splitlines()), 1)

    def test_a_refresh_that_moves_a_foreign_edge_fails_and_commits_nothing(self) -> None:
        app = self.pult(drift_lock("0.52.0", "v0.23.2", NEW_SHA, second=True))
        out = io.StringIO()
        with mock.patch.object(bump, "run"), mock.patch.object(bump, "refresh_locks", side_effect=self.refresh), \
                mock.patch.object(bump, "locked_check", return_value="a package is not in the lock"), \
                contextlib.redirect_stdout(out):
            self.assertFalse(bump.bump_app("pult", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertIn("Cargo.lock: tempfile 3.27.0: windows-sys 0.61.2 -> 0.52.0", out.getvalue())
        self.assertIn("not put back: a package is not in the lock", out.getvalue())
        self.assertEqual(len(self.git(app, "log", "--oneline").splitlines()), 1)
        self.assertIn('"windows-sys 0.52.0"', (app / "Cargo.lock").read_text(), "the refreshed lock is left as it was")

    def test_a_foreign_edge_is_put_back_when_cargo_takes_the_lock(self) -> None:
        app = self.pult(drift_lock("0.52.0", "v0.23.2", NEW_SHA, second=True))
        out = io.StringIO()
        with mock.patch.object(bump, "run"), mock.patch.object(bump, "refresh_locks", side_effect=self.refresh), \
                mock.patch.object(bump, "locked_check", return_value=None) as check, contextlib.redirect_stdout(out):
            self.assertTrue(bump.bump_app("pult", self.tmp, "v0.23.2", NEW_SHA, self.args))
        check.assert_called_once()
        lock = (app / "Cargo.lock").read_text()
        self.assertIn('"windows-sys 0.61.2"', lock)
        self.assertNotIn('"windows-sys 0.52.0"', lock)
        self.assertIn("tag=v0.23.2#" + NEW_SHA, lock, "the kit itself stays at the new tag")
        self.assertIn("put back outside appkit: Cargo.lock: tempfile 3.27.0", out.getvalue())
        self.assertNotIn("outside appkit", self.git(app, "log", "-1", "--format=%B"))

    def test_restore_edges_touches_only_the_moved_package(self) -> None:
        before = drift_lock("0.61.2", second=True)
        after = drift_lock("0.52.0", "v0.23.2", NEW_SHA, second=True)
        fixed = bump.restore_edges(before, after)
        self.assertEqual(bump.lock_drift(before, fixed), [])
        self.assertEqual(fixed, drift_lock("0.61.2", "v0.23.2", NEW_SHA, second=True))

    def test_allowed_drift_is_committed_and_named_in_the_commit(self) -> None:
        app = self.pult(drift_lock("0.52.0", "v0.23.2", NEW_SHA, second=True))
        self.args.allow_lock_drift = True
        with mock.patch.object(bump, "run"), mock.patch.object(bump, "refresh_locks", side_effect=self.refresh), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertTrue(bump.bump_app("pult", self.tmp, "v0.23.2", NEW_SHA, self.args))
        body = self.git(app, "log", "-1", "--format=%B")
        self.assertIn("- Cargo.lock: tempfile 3.27.0: windows-sys 0.61.2 -> 0.52.0", body)

    def test_a_refresh_that_moves_the_kit_only_commits_without_a_note(self) -> None:
        app = self.pult(drift_lock("0.61.2", "v0.23.2", NEW_SHA, second=True))
        with mock.patch.object(bump, "run"), mock.patch.object(bump, "refresh_locks", side_effect=self.refresh), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertTrue(bump.bump_app("pult", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertNotIn("outside appkit", self.git(app, "log", "-1", "--format=%B"))


class AppDirTest(unittest.TestCase):
    """--app-dir: the one app is bumped in a folder of any name (a worktree), no junction named after the app."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.args = type("Args", (), {"dry_run": False, "commit": True, "no_lock": False})()

    def test_the_app_is_bumped_in_the_given_folder_whatever_it_is_called(self) -> None:
        repos = self.tmp / "repos"
        repos.mkdir()
        tree = make_app(self.tmp, "claude-chat-ai-bump", full=False)
        subprocess.run(["git", "-C", str(tree), "init", "-q"], check=True)
        subprocess.run(["git", "-C", str(tree), "add", "."], check=True)
        subprocess.run(["git", "-C", str(tree), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "s"],
                       check=True)
        self.args.app_dir = str(tree)
        with mock.patch.object(bump, "run"), contextlib.redirect_stdout(io.StringIO()):
            self.assertTrue(bump.bump_app("ai-desktop", repos, "v0.23.2", NEW_SHA, self.args))
        self.assertIn(f"@{NEW_SHA} # v0.23.2", (tree / ".github" / "workflows" / "rolling.yml").read_text())

    def test_without_the_option_the_app_is_looked_up_by_name(self) -> None:
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertFalse(bump.bump_app("ai-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args))
        self.assertIn("no clone at", out.getvalue())

    def test_the_option_needs_exactly_one_app(self) -> None:
        with mock.patch.object(bump, "resolve_tag", return_value=NEW_SHA), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(bump.main(["v0.23.2", "--apps", "pult,takt", "--app-dir", str(self.tmp)]), 2)


class AppTestsTest(unittest.TestCase):
    """After the bump the app's own unit tests (`pnpm test` in its page folder) run; red ones make it not done."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.args = type("Args", (), {"dry_run": False, "commit": False, "no_lock": False, "no_tests": False})()
        self.app = make_app(self.tmp, "tasks-desktop", full=True)
        subprocess.run(["git", "-C", str(self.app), "init", "-q"], check=True)
        subprocess.run(["git", "-C", str(self.app), "add", "."], check=True)
        subprocess.run(["git", "-C", str(self.app), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "s"],
                       check=True)

    def bump_with(self, fail_tests: bool) -> tuple[bool, list[list[str]], str]:
        calls: list[list[str]] = []

        def run(cmd, cwd, env=None, secret=""):
            calls.append(cmd)
            if fail_tests and cmd[-1] == "test":
                raise RuntimeError("failed:\n      3 tests failed")

        out = io.StringIO()
        with mock.patch.object(bump, "run", side_effect=run), mock.patch.object(bump, "refresh_locks"), \
                mock.patch.object(bump, "gh_token", return_value="tok"), \
                mock.patch.object(bump.shutil, "which", return_value="pnpm"), contextlib.redirect_stdout(out):
            ok = bump.bump_app("tasks-desktop", self.tmp, "v0.23.2", NEW_SHA, self.args)
        return ok, calls, out.getvalue()

    def test_green_tests_leave_the_app_done_and_install_a_folder_without_modules_first(self) -> None:
        ok, calls, _ = self.bump_with(fail_tests=False)
        self.assertTrue(ok)
        self.assertEqual([c[1:] for c in calls if c[0] == "pnpm"], [["install", "--frozen-lockfile"], ["test"]])

    def test_red_tests_make_the_app_not_done(self) -> None:
        ok, _, out = self.bump_with(fail_tests=True)
        self.assertFalse(ok)
        self.assertIn("tests of tasks-desktop are red after the bump", out)
        self.assertIn("3 tests failed", out)

    def test_no_tests_skips_them(self) -> None:
        self.args.no_tests = True
        ok, calls, _ = self.bump_with(fail_tests=True)
        self.assertTrue(ok)
        self.assertNotIn("test", [c[-1] for c in calls])

    def test_an_app_without_a_page_runs_no_tests(self) -> None:
        # stopped at the token: a later failure would print the environment of the run, secrets included
        with mock.patch.object(bump, "gh_token", side_effect=AssertionError("the tests were started")):
            bump.run_app_tests(self.app, "cargo")
            bump.run_app_tests(self.app, "workflows")


class OutputEncodingTest(unittest.TestCase):
    """The script as a process whose standard output is cp1252 (what a redirected output has on Windows), in a
    throw-away appkit with an origin and two apps; nothing is replaced, and no app of a real clone is reached."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def git(self, repo: Path, *args: str) -> str:
        res = subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t",
                              "-c", "commit.gpgsign=false", *args], check=True, capture_output=True, text=True)
        return res.stdout

    def commit_all(self, repo: Path) -> None:
        self.git(repo, "init", "-q", "-b", "main")
        self.git(repo, "add", ".")
        self.git(repo, "commit", "-q", "-m", "start")

    def test_a_character_outside_the_code_page_does_not_end_the_run_at_the_first_red_app(self) -> None:
        kit = self.tmp / "appkit"
        (kit / "tools").mkdir(parents=True)
        script = kit / "tools" / "bump-apps.py"
        shutil.copyfile(Path(__file__).with_name("bump-apps.py"), script)
        (kit / "docs").mkdir()
        shutil.copyfile(bump.APPKIT / "docs" / "RELEASING.md", kit / "docs" / "RELEASING.md")
        self.commit_all(kit)
        self.git(kit, "tag", "--no-sign", "v0.23.2")
        self.git(self.tmp, "clone", "-q", "--bare", str(kit), str(self.tmp / "origin.git"))
        self.git(kit, "remote", "add", "origin", str(self.tmp / "origin.git"))
        # the pin check of the first app is red and prints U+276F as vitest does, in UTF-8; the second app's is green
        red = make_app(self.tmp, "ai-desktop", full=False)
        (red / "tools" / "check-release-kit-pin.py").write_text(
            "import sys\nsys.stdout.buffer.write((chr(0x276F) + ' a.test.ts\\n').encode('utf-8'))\nsys.exit(1)\n",
            encoding="utf-8")
        self.commit_all(red)
        self.commit_all(make_workflows_app(self.tmp, "takt"))

        env = {k: v for k, v in os.environ.items() if k != "PYTHONUTF8"}
        env["PYTHONIOENCODING"] = "cp1252"
        done = subprocess.run([sys.executable, str(script), "v0.23.2", "--apps", "ai-desktop,takt"], env=env,
                              capture_output=True)
        out, err = done.stdout.decode("cp1252"), done.stderr.decode("cp1252")
        self.assertNotIn("Traceback", err)
        self.assertEqual(done.returncode, 1, out + err)
        self.assertIn("   FAILED: failed:", out)
        self.assertIn(ascii(chr(0x276F)).strip("'") + " a.test.ts", out, "the finding, its character escaped")
        self.assertIn("git checkout -- . to undo", out)
        self.assertIn("== takt (workflows)", out)
        self.assertIn("ok: pins agree on v0.23.2", out, "the next app was bumped")
        self.assertIn("NOT done: ai-desktop", out)


if __name__ == "__main__":
    unittest.main(argv=[sys.argv[0]])
