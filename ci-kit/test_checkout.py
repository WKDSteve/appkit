"""Tests of the lean checkout (checkout/): checkout.sh against repositories in a temp folder, and the shape of the action.

    python -m unittest discover -s ci-kit -p "test_*.py" -v
"""

from __future__ import annotations

import os
import re
import shutil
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


class LeanCheckout(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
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
                   GITHUB_WORKSPACE=str(self.work), CHECKOUT_REPOSITORY="me/app")
        env.update({f"CHECKOUT_{k.upper()}": v for k, v in inputs.items()})
        return subprocess.run([BASH, str(SCRIPT)], capture_output=True, text=True, encoding="utf-8", env=env)

    def ok(self, **inputs: str) -> str:
        done = self.run_script(**inputs)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        return done.stdout

    def refused(self, why: str, **inputs: str) -> None:
        done = self.run_script(**inputs)
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertIn(why, done.stderr)

    def test_the_commit_of_the_run_and_nothing_else(self) -> None:
        self.ok()
        self.assertEqual((self.work / "app.txt").read_text(encoding="utf-8"), "one\n", "not the newest of main")
        self.assertEqual(git(self.work, "rev-parse", "HEAD"), self.first)
        self.assertEqual(git(self.work, "status", "--porcelain"), "")

    def test_a_second_run_takes_away_what_the_first_left(self) -> None:
        self.ok()
        (self.work / "app.txt").write_text("changed\n", encoding="utf-8")
        for name in ("left.txt", "target/out", "nested/target/out"):
            (self.work / name).parent.mkdir(parents=True, exist_ok=True)
            (self.work / name).write_text("x", encoding="utf-8")
        self.ok(keep="target/\n")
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
        for path in ("../outside", "a/../../outside", ".", ".git/x", "/outside", "C:/outside", "a\\b"):
            with self.subTest(path=path):
                self.refused("the path", path=path)
        link = self.work / "link"
        if os.name == "nt":
            subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(outside)], check=True, capture_output=True)
        else:
            link.symlink_to(outside)
        self.addCleanup(lambda: os.path.lexists(link) and (link.rmdir() if os.name == "nt" else link.unlink()))
        self.refused("leads out of the workspace", path="link")
        self.assertEqual([p.name for p in outside.iterdir()], ["mine.txt"])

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
        last = self.TEXT.rsplit("\n    - ", 1)[1]
        self.assertTrue(last.startswith(
            "if: steps.unix.outcome != 'success' && steps.windows.outcome != 'success'\n"), last)
        self.assertRegex(last, r"uses: actions/checkout@[0-9a-f]{40} # v")
        for name in ("repository", "ref", "path", "token"):
            self.assertIn(f"        {name}: ${{{{ inputs.{name} }}}}\n", last)

    def test_both_systems_give_the_script_every_input(self) -> None:
        for name in ("repository", "ref", "path", "keep", "token"):
            self.assertEqual(self.TEXT.count(f"        CHECKOUT_{name.upper()}: ${{{{ inputs.{name} }}}}\n"), 2, name)


if __name__ == "__main__":
    unittest.main()
