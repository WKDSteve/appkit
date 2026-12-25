"""Tests of the lean checkout (checkout/): checkout.sh against repositories in a temp folder, and the shape of the action.

    python -m unittest discover -s ci-kit -p "test_*.py" -v
"""

from __future__ import annotations

import os
import re
import shutil
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

KIT = Path(__file__).resolve().parent
SCRIPT = KIT / "checkout" / "checkout.sh"
# `bash` on the PATH of Windows may be the one of WSL.
BASH = r"C:\Program Files\Git\bin\bash.exe" if os.name == "nt" else shutil.which("bash")


def git(repo: Path, *args: str) -> str:
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    done = subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", "-c",
                           "commit.gpgsign=false", "-c", "core.hooksPath=", *args], check=True, capture_output=True,
                          text=True, env=env)
    return done.stdout.strip()


def remove(folder: Path) -> None:
    """The temp folder of a test; git writes its objects read-only, which Windows does not delete."""
    for base, _, files in os.walk(folder):
        for name in files:
            os.chmod(os.path.join(base, name), stat.S_IWRITE | stat.S_IREAD)
    shutil.rmtree(folder)


class LeanCheckout(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(remove, self.tmp)
        self.app = self.tmp / "server/me/app"
        self.job: dict[str, str] = {}
        self.first = self.repository("me/app", "app.txt")
        self.repository("me/dep", "dep.txt")
        self.work = self.tmp / "work"
        self.work.mkdir()

    def repository(self, name: str, file: str) -> str:
        """A repository of `name` as the server has it: a commit, then a newer one on main, a branch at the first."""
        repo = self.tmp / "server" / name
        repo.mkdir(parents=True)
        git(repo, "init", "-q", "-b", "main")
        git(repo, "config", "uploadpack.allowAnySHA1InWant", "true")
        (repo / file).write_text("one\n", encoding="utf-8")
        (repo / ".gitignore").write_text("target/\n", encoding="utf-8")
        git(repo, "add", ".")
        git(repo, "commit", "-q", "-m", "one")
        first = git(repo, "rev-parse", "HEAD")
        git(repo, "branch", "ci-verified")
        (repo / file).write_text("two\n", encoding="utf-8")
        git(repo, "commit", "-q", "-a", "-m", "two")
        return first

    def run_script(self, **inputs: str) -> subprocess.CompletedProcess[str]:
        env = {k: v for k, v in os.environ.items() if not k.startswith(("GIT_", "GITHUB_", "CHECKOUT_"))}
        env.update(GITHUB_SERVER_URL=(self.tmp / "server").as_uri(), GITHUB_REPOSITORY="me/app", GITHUB_SHA=self.first,
                   GITHUB_WORKSPACE=str(self.work), GITHUB_OUTPUT=str(self.tmp / "output"), CHECKOUT_REPOSITORY="me/app")
        env.update(self.job)
        (self.tmp / "output").write_text("", encoding="utf-8")
        env.update({f"CHECKOUT_{k.upper()}": v for k, v in inputs.items()})
        return subprocess.run([BASH, str(SCRIPT)], capture_output=True, text=True, encoding="utf-8", env=env)

    def ok(self, **inputs: str) -> str:
        done = self.run_script(**inputs)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(self.output(), "path_ok=true\nlean=true\n")
        return done.stdout

    def refused(self, why: str, **inputs: str) -> None:
        done = self.run_script(**inputs)
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertIn(why, done.stderr)
        self.assertNotIn("lean=true", self.output())

    def test_the_commit_of_the_run_and_nothing_else(self) -> None:
        self.ok()
        self.assertEqual((self.work / "app.txt").read_text(encoding="utf-8"), "one\n", "not the newest of main")
        self.assertEqual(git(self.work, "rev-parse", "HEAD"), self.first)
        self.assertEqual(git(self.work, "status", "--porcelain"), "")

    def test_a_second_run_takes_away_what_the_first_left(self) -> None:
        self.ok()
        (self.work / "app.txt").write_text("changed\n", encoding="utf-8")
        for name in ("left.txt", "target/out", "nested/target/out", "nested/keep/out"):
            (self.work / name).parent.mkdir(parents=True, exist_ok=True)
            (self.work / name).write_text("x", encoding="utf-8")
        self.ok(keep="target/\nnested/keep/\n")
        self.assertTrue((self.work / "nested/keep/out").exists(), "keep below another folder")
        self.assertFalse((self.work / "nested/target").exists(), "keep is from the top")
        self.assertEqual((self.work / "app.txt").read_text(encoding="utf-8"), "one\n")
        self.assertFalse((self.work / "left.txt").exists())
        self.assertTrue((self.work / "target" / "out").exists(), "keep")
        self.ok()
        self.assertFalse((self.work / "target").exists(), "ignored files go too")

    def test_another_repository_at_a_branch_into_a_folder(self) -> None:
        self.ok()
        self.ok(repository="me/dep", ref="ci-verified", path=".deps/dep")
        self.assertEqual((self.work / ".deps/dep/dep.txt").read_text(encoding="utf-8"), "one\n")
        self.ok(repository="me/dep", path=".deps/dep")
        self.assertEqual((self.work / ".deps/dep/dep.txt").read_text(encoding="utf-8"), "two\n", "its default branch")
        self.assertEqual((self.work / "app.txt").read_text(encoding="utf-8"), "one\n", "the workspace is as it was")

    def test_a_doubt_ends_it_and_cleans_nothing(self) -> None:
        self.ok()
        (self.work / "left.txt").write_text("x", encoding="utf-8")
        self.refused("could not be fetched", ref="0" * 40)
        self.refused("could not be fetched", ref="no-such-branch")
        self.refused("another repository", repository="me/dep")
        self.refused("is no 'folder/'", keep="/target/")
        self.refused("is no 'folder/'", keep="target")
        self.refused("is none this takes", ref="--upload-pack=x")
        self.refused("is not owner/name", repository="../app")
        self.assertTrue((self.work / "left.txt").exists())

    def test_nothing_outside_the_workspace_is_touched(self) -> None:
        outside = self.tmp / "outside"
        outside.mkdir()
        (outside / "mine.txt").write_text("x", encoding="utf-8")
        for path in ("../outside", "a/../../outside", ".", ".git/x", ".GIT/x", ".git./x", "...", "/outside", "C:/outside",
                     "a\\b"):
            with self.subTest(path=path):
                self.refused("the path", path=path)
        self.link(self.work / "link", outside)
        for path in ("link", "link/a/b"):
            self.refused("leads out of the workspace", path=path)
            self.assertNotIn("path_ok", self.output(), "actions/checkout must not follow")
        self.assertEqual([p.name for p in outside.iterdir()], ["mine.txt"])

    def test_the_folder_is_checked_before_every_doubt(self) -> None:
        """Else the doubt has actions/checkout run, and that one empties the folder behind the link."""
        outside = self.tmp / "outside"
        outside.mkdir()
        self.link(self.work / "link", outside)
        for doubt in ({"ref": "feature@x"}, {"ref": "fix+1"}, {"keep": "/target"}, {"repository": "no-name"}):
            with self.subTest(doubt=doubt):
                self.refused("leads out of the workspace", path="link", **doubt)
                self.assertNotIn("path_ok", self.output())
                self.refused("the full checkout follows", path="inside", **doubt)
                self.assertIn("path_ok=true", self.output(), "a folder of the workspace: actions/checkout may")

    def test_a_script_that_breaks_off_says_nothing_of_the_folder(self) -> None:
        self.job = {"GITHUB_WORKSPACE": str(self.tmp / "no-such-folder")}
        done = self.run_script()
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual(self.output(), "")

    def link(self, at: Path, to: Path) -> None:
        """A link to a folder, on Windows a junction, which needs no rights; taken away before the temp folder is."""
        if os.name == "nt":
            subprocess.run(["cmd", "/c", "mklink", "/J", str(at), str(to)], check=True, capture_output=True)
        else:
            at.symlink_to(to)
        # Only while it still is one: the script puts a folder of its own there.
        self.addCleanup(lambda: at.resolve() != at and (at.rmdir() if os.name == "nt" else at.unlink()))

    def output(self) -> str:
        return (self.tmp / "output").read_text(encoding="utf-8")

    def test_a_link_in_the_place_of_a_folder_of_the_repository(self) -> None:
        """git writes and deletes through it: in a folder both commits have, one only the old and one only the new has."""
        for sub in ("sub/a.txt", "sub/deep/b.txt"):
            (self.app / sub).parent.mkdir(parents=True, exist_ok=True)
            (self.app / sub).write_text("s", encoding="utf-8")
        git(self.app, "add", ".")
        git(self.app, "commit", "-q", "-m", "sub")
        with_sub = git(self.app, "rev-parse", "HEAD")
        for old, new in ((with_sub, with_sub), (with_sub, self.first), (self.first, with_sub)):
            with self.subTest(old=old, new=new):
                self.ok(ref=old)
                outside = self.tmp / f"outside-{old[:8]}-{new[:8]}"
                (outside / "deep").mkdir(parents=True)
                for name in ("a.txt", "mine.txt", "deep/b.txt"):
                    (outside / name).write_text("mine", encoding="utf-8")
                if old == with_sub:
                    shutil.rmtree(self.work / "sub")
                self.link(self.work / "sub", outside)
                self.ok(ref=new)
                for name in ("a.txt", "mine.txt", "deep/b.txt"):
                    self.assertEqual((outside / name).read_text(encoding="utf-8"), "mine", name)
                self.assertEqual((self.work / "sub/a.txt").exists(), new == with_sub)

    def test_what_an_earlier_job_set_up_is_gone(self) -> None:
        self.ok()
        git(self.work, "sparse-checkout", "set", "--no-cone", "nothing-of-it")
        self.assertFalse((self.work / "app.txt").exists(), "the test: the file is left out")
        away = self.tmp / "away"
        away.mkdir()
        git(self.work, "config", "core.worktree", str(away))
        self.ok()
        self.assertTrue((self.work / "app.txt").exists())
        self.assertEqual(list(away.iterdir()), [])

    def test_a_lock_an_ended_job_left_is_a_doubt(self) -> None:
        self.ok()
        (self.work / ".git/index.lock").write_text("", encoding="utf-8")
        self.refused("could not be checked out", ref="main")

    def test_the_branch_before_the_tag_of_the_same_name(self) -> None:
        git(self.app, "tag", "ci-verified", "main")
        git(self.app, "tag", "v1", self.first)
        for ref in ("ci-verified", "v1"):
            self.ok(ref=ref)
            self.assertEqual(git(self.work, "rev-parse", "HEAD"), self.first, ref)

    def test_the_repository_of_the_run_in_other_letters(self) -> None:
        os.rename(self.tmp / "server/me", self.tmp / "server/ME")
        self.ok(repository="ME/app")
        self.assertEqual(git(self.work, "rev-parse", "HEAD"), self.first)

    def test_the_git_variables_of_the_job_do_not_count(self) -> None:
        away = self.tmp / "away-index"
        self.job = {"GIT_INDEX_FILE": str(away), "GIT_DIR": str(self.tmp / "no"), "GIT_CONFIG_PARAMETERS": "'a.b'='c'"}
        self.ok()
        self.assertFalse(away.exists())

    def test_no_hook_and_no_filter_sees_the_token(self) -> None:
        (self.app / ".gitattributes").write_text("*.txt filter=see\n", encoding="utf-8")
        git(self.app, "add", ".")
        git(self.app, "commit", "-q", "-m", "filter")
        seen = (self.tmp / "seen").as_posix()
        (self.tmp / "hooks").mkdir()
        hook = self.tmp / "hooks/post-checkout"
        hook.write_text(f"#!/bin/sh\necho hook >>'{seen}'\n", encoding="utf-8", newline="\n")
        hook.chmod(0o755)
        config = self.tmp / "gitconfig"
        config.write_text(f"[core]\n\thooksPath = {(self.tmp / 'hooks').as_posix()}\n"
                          f"[filter \"see\"]\n\tsmudge = \"env >>'{seen}'; cat\"\n", encoding="utf-8")
        self.job = {"GIT_CONFIG_GLOBAL": str(config)}
        out = self.ok(ref="main", token="s3cret-token")
        basic = re.search(r"::add-mask::(\S+)", out).group(1)
        text = Path(seen).read_text(encoding="utf-8", errors="replace")
        self.assertIn("GIT_LFS_SKIP_SMUDGE=1", text, "the test: the filter ran")
        self.assertNotIn(basic, text)
        self.assertNotIn("s3cret-token", text)
        self.assertNotIn("hook", [line.strip() for line in text.splitlines()])

    def test_a_repository_above_the_workspace_is_not_taken(self) -> None:
        git(self.tmp, "init", "-q", "-b", "main")
        (self.tmp / "mine.txt").write_text("x", encoding="utf-8")
        self.ok()
        self.assertTrue((self.tmp / "mine.txt").exists())
        self.assertTrue((self.work / ".git").is_dir())

    def test_the_token_is_masked_and_not_kept(self) -> None:
        out = self.ok(token="s3cret-token")
        self.assertRegex(out, r"(?m)^::add-mask::\S+$")
        self.assertNotIn("s3cret-token", out)
        basic = re.search(r"::add-mask::(\S+)", out).group(1)
        for file in (self.work / ".git").rglob("*"):
            if file.is_file():
                held = file.read_bytes()
                self.assertNotIn(b"s3cret-token", held, file)
                self.assertNotIn(basic.encode(), held, file)


class TheAction(unittest.TestCase):
    TEXT = (KIT / "checkout" / "action.yml").read_text(encoding="utf-8")

    def test_the_full_checkout_follows_a_lean_one_that_did_not_work(self) -> None:
        self.assertEqual(self.TEXT.count("continue-on-error: true"), 2)
        guard, last = self.TEXT.rsplit("\n    - ", 2)[1:]
        self.assertTrue(guard.startswith(
            "if: steps.unix.outputs.path_ok != 'true' && steps.windows.outputs.path_ok != 'true'\n"), guard)
        self.assertIn("run: exit 1", guard)
        self.assertTrue(last.startswith(
            "if: >-\n"
            "        (steps.unix.outputs.path_ok == 'true' || steps.windows.outputs.path_ok == 'true')\n"
            "        && steps.unix.outputs.lean != 'true' && steps.windows.outputs.lean != 'true'\n"), last)
        self.assertRegex(last, r"uses: actions/checkout@[0-9a-f]{40} # v")
        for name in ("repository", "ref", "path", "token"):
            self.assertIn(f"        {name}: ${{{{ inputs.{name} }}}}\n", last)

    def test_both_systems_give_the_script_every_input(self) -> None:
        for name in ("repository", "ref", "path", "keep", "token"):
            self.assertEqual(self.TEXT.count(f"        CHECKOUT_{name.upper()}: ${{{{ inputs.{name} }}}}\n"), 2, name)


if __name__ == "__main__":
    unittest.main()
