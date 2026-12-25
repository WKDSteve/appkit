"""Tests of check_copies.py: python -m unittest discover -s ci-kit -p "test_*.py" """

from __future__ import annotations

import contextlib
import io
import sys
import tempfile
import unittest
from pathlib import Path

KIT = Path(__file__).resolve().parent
sys.path.insert(0, str(KIT))

import check_copies  # noqa: E402

TOOL, TEST = "check-control-chars.py", "test_check_control_chars.py"


class Copies(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="appkit-")
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def take(self, folder="tools"):
        """The copies as an app takes them."""
        (self.root / folder).mkdir()
        for name in (TOOL, TEST):
            (self.root / folder / name).write_bytes((KIT.parent / "tools" / name).read_bytes())

    def run_check(self):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = check_copies.main(["--root", str(self.root)])
        return code, out.getvalue() + err.getvalue()

    def test_a_copy_taken_word_for_word_passes_in_either_folder(self):
        for folder in ("tools", "scripts"):
            with self.subTest(folder=folder):
                self.take(folder)
        code, said = self.run_check()
        self.assertEqual(code, 0, said)
        for folder in ("tools", "scripts"):
            self.assertIn(f"{folder}/{TOOL}, {folder}/{TEST}", said)

    def test_one_changed_byte_is_refused_and_the_file_is_named(self):
        self.take()
        for name in (TOOL, TEST):
            with self.subTest(name=name):
                path = self.root / "tools" / name
                good = path.read_bytes()
                path.write_bytes(good[:-2] + bytes([good[-2] ^ 1]) + good[-1:])
                code, said = self.run_check()
                path.write_bytes(good)
                self.assertEqual(code, 1, said)
                self.assertIn(f"tools/{name} is not appkit's tools/{name}", said)
        self.assertEqual(self.run_check()[0], 0)

    def test_line_ends_of_a_windows_checkout_do_not_count(self):
        self.take()
        path = self.root / "tools" / TOOL
        path.write_bytes(check_copies.plain(path.read_bytes()).replace(b"\n", b"\r\n"))
        self.assertEqual(self.run_check()[0], 0)

    def test_the_tool_without_its_test_is_refused(self):
        self.take()
        (self.root / "tools" / TEST).unlink()
        code, said = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn(f"tools/{TEST} is missing", said)

    def test_an_app_without_the_tool_is_not_asked_for_it(self):
        self.assertEqual(self.run_check(), (0, "check_copies: no copy of a tool here\n"))

    def test_the_guard_of_the_shape_runs_it_in_every_app(self):
        # an app has `ci-kit/check` in its workflow already: the copies are held without a step of their own
        action = (KIT / "check" / "action.yml").read_text(encoding="utf-8")
        self.assertIn("/../check_copies.py", action)


if __name__ == "__main__":
    unittest.main()
