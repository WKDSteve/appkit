"""Tests of ci-affected.py: a step runs only when the diff reaches its paths, and never skips on a guess.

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

SPEC = importlib.util.spec_from_file_location("ci_affected", Path(__file__).with_name("ci-affected.py"))
affected = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(affected)

OK = [sys.executable, "-c", "print('ran')"]
RED = [sys.executable, "-c", "raise SystemExit(3)"]


class ReachesTest(unittest.TestCase):
    def test_a_file_and_a_folder_below_a_path_count_but_a_name_prefix_does_not(self) -> None:
        self.assertEqual(affected.reaches(["crates/a/src/lib.rs"], ["crates"]), "crates/a/src/lib.rs")
        self.assertEqual(affected.reaches(["Cargo.lock"], ["Cargo.toml", "Cargo.lock"]), "Cargo.lock")
        self.assertEqual(affected.reaches(["crates-extra/x.rs"], ["crates"]), None)
        self.assertEqual(affected.reaches(["tools/x.py"], ["crates/"]), None)


class RepoTest(unittest.TestCase):
    """main() in a throw-away repository: one commit on `main`, then a commit on a branch."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.git("init", "-q", "-b", "main")
        self.commit("start", {"crates/a.rs": "1", "tools/t.py": "1"})
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")
        self.git("checkout", "-q", "-b", "work")

    def git(self, *args: str) -> str:
        res = subprocess.run(["git", "-C", str(self.tmp), "-c", "user.name=t", "-c", "user.email=t@t",
                              "-c", "commit.gpgsign=false", *args], check=True, capture_output=True, text=True)
        return res.stdout

    def commit(self, message: str, files: dict[str, str]) -> None:
        for name, text in files.items():
            path = self.tmp / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
            self.git("add", name)
        self.git("commit", "-q", "-m", message)

    def run_main(self, *argv: str) -> tuple[int, str]:
        out = io.StringIO()
        cwd = Path.cwd()
        os.chdir(self.tmp)
        try:
            with contextlib.redirect_stdout(out):
                code = affected.main(list(argv))
        finally:
            os.chdir(cwd)
        return code, out.getvalue()

    def test_a_diff_that_misses_the_paths_does_not_run_the_command(self) -> None:
        self.commit("tool", {"tools/t.py": "2"})
        code, out = self.run_main("--paths", "crates,Cargo.toml", "--", *RED)
        self.assertEqual(code, 0)
        self.assertIn("not run", out)

    def test_a_diff_that_reaches_a_path_runs_it_and_returns_its_exit_code(self) -> None:
        self.commit("tool", {"tools/t.py": "2"})
        self.commit("rust", {"crates/a.rs": "2"})
        code, out = self.run_main("--paths", "crates", "--", *RED)
        self.assertEqual(code, 3, "an earlier commit of the branch counts too: the base is origin/main, not the parent")
        self.assertIn("crates/a.rs changed: run", out)

    def test_a_commit_already_on_the_base_is_compared_with_its_parent(self) -> None:
        self.git("checkout", "-q", "main")
        self.commit("rust", {"crates/a.rs": "2"})
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")
        code, out = self.run_main("--paths", "crates", "--", *OK)
        self.assertEqual(code, 0)
        self.assertIn("crates/a.rs changed: run", out)

    def test_without_a_base_every_path_counts_and_the_command_runs(self) -> None:
        self.git("update-ref", "-d", "refs/remotes/origin/main")
        self.commit("tool", {"tools/t.py": "2"})
        code, out = self.run_main("--paths", "crates", "--", *RED)
        self.assertEqual(code, 3)
        self.assertIn("cannot compare", out)

    def test_a_missing_command_or_paths_is_a_usage_error(self) -> None:
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            self.assertEqual(affected.main(["--paths", "crates"]), 2)
            self.assertEqual(affected.main(["--paths", "", "--", *OK]), 2)


if __name__ == "__main__":
    unittest.main(argv=[sys.argv[0]])
