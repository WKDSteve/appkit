"""Tests of run-unittests.py: every test found runs once, a failure fails the run with its output, and a run that
ran fewer tests than it found is no pass.

    python -m unittest discover tools
"""

import importlib.util
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("run-unittests.py")
SPEC = importlib.util.spec_from_file_location("run_unittests", SCRIPT)
runner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runner)


class Suite(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="run-unittests-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def write(self, name, body):
        (self.tmp / name).write_text(textwrap.dedent(body), encoding="utf-8")

    def run_it(self, *args):
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args, str(self.tmp)],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            check=False,
        )

    def test_every_test_runs_once_across_the_processes(self):
        # Each test leaves a file of its own, named after it, in one folder: after the run every name is there, and a
        # test that ran twice fails on the second one (the file is created exclusively, mode "x"). One shared log
        # that every test appends to would not do: on Windows an append is no atomic step across processes, and
        # under load two of them overwrite each other's line (measured: 8 processes lost about a fifth of 1200
        # lines), so a name went missing although the run was right (appkit run 49641310212).
        ran = self.tmp / "ran"
        ran.mkdir()
        for module in ("test_a", "test_b"):
            self.write(f"{module}.py", f"""
                import unittest
                RAN = {str(ran)!r}
                class T(unittest.TestCase):
                {"".join(f'''
                    def test_{i}(self):
                        with open(RAN + "/{module}.{i}", "x", encoding="utf-8"):
                            pass
                ''' for i in range(5))}
            """)
        done = self.run_it("--jobs", "3", "--chunk", "2")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIn("10 of 10 tests in 6 chunks, 3 at a time", done.stdout)
        self.assertEqual(
            sorted(p.name for p in ran.iterdir()),
            sorted(f"{m}.{i}" for m in ("test_a", "test_b") for i in range(5)),
        )

    def test_a_failure_fails_the_run_and_shows_its_output(self):
        self.write("test_a.py", """
            import unittest
            class T(unittest.TestCase):
                def test_good(self):
                    pass
                def test_bad(self):
                    self.assertEqual(1, 2, "the message of the failure")
        """)
        done = self.run_it("--chunk", "1")
        self.assertEqual(done.returncode, 1)
        self.assertIn("the message of the failure", done.stderr)
        self.assertRegex(done.stdout, r"FAIL .* test_a\.T\.test_bad")
        self.assertRegex(done.stdout, r"ok .* test_a\.T\.test_good")

    def test_a_module_that_does_not_import_fails_the_run(self):
        self.write("test_a.py", "import no_such_module_here\n")
        done = self.run_it()
        self.assertEqual(done.returncode, 1)
        self.assertIn("do not import", done.stderr)

    def test_no_test_is_exit_2(self):
        self.assertEqual(self.run_it().returncode, 2)

    def test_the_working_directory_stays_and_the_start_dir_is_importable(self):
        # As `python -m unittest discover -s DIR`: relative paths of a test start where the run started, and a
        # helper module beside the tests imports.
        self.write("helper_mod.py", "VALUE = 7\n")
        self.write("test_a.py", """
            import os, unittest
            import helper_mod
            class T(unittest.TestCase):
                def test_cwd(self):
                    self.assertEqual(helper_mod.VALUE, 7)
                    self.assertTrue(os.path.isfile(os.path.join("tools", "run-unittests.py")), os.getcwd())
        """)
        done = subprocess.run(
            [sys.executable, str(SCRIPT), str(self.tmp)],
            cwd=SCRIPT.parent.parent,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)


    def test_a_chunk_writes_utf_8_whatever_the_code_page(self):
        self.write("test_a.py", """
            import unittest
            class T(unittest.TestCase):
                def test_prints(self):
                    print("checked \\u2713 \\u00fc")
        """)
        done = self.run_it()
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIn("1 of 1 tests in 1 chunks", done.stdout)


class Pieces(unittest.TestCase):
    def test_chunks_keep_a_class_together_and_cut_at_the_size(self):
        ids = ["m.A.t1", "m.A.t2", "m.A.t3", "m.B.t1", "n.C.t1", "n.C.t2"]
        self.assertEqual(
            runner.chunks(ids, 2),
            [["m.A.t1", "m.A.t2"], ["m.A.t3"], ["m.B.t1"], ["n.C.t1", "n.C.t2"]],
        )

    def test_ran_reads_the_count_of_unittest_and_zero_without_it(self):
        self.assertEqual(runner.ran("...\nRan 12 tests in 3.4s\n\nOK\n"), 12)
        self.assertEqual(runner.ran("Ran 1 test in 0.0s\n"), 1)
        self.assertEqual(runner.ran("Traceback ...\n"), 0)
        self.assertEqual(runner.ran("Ran 99 tests in 1s (printed by a test)\nRan 2 tests in 0.1s\n\nOK\n"), 2)


if __name__ == "__main__":
    unittest.main()
