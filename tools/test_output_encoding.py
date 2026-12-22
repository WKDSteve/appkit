"""Tests that a tool says what it found when its standard output cannot carry every character: redirected on Windows it
has the code page (cp1252), and a file name, a line of source or a value out of a JSON file may hold a character
outside it. Each tool runs in a process of its own whose output is cp1252 on every system; bump-apps.py, which prints
the output of other programs, has its test of this in test_bump_apps.py.

    python -m unittest discover tools
"""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
# U+276F, built from its number: cp1252 has no such character. ESCAPED is what a tool prints for it.
ARROW = chr(0x276F)
ESCAPED = ascii(ARROW).strip("'")


class OutsideTheCodePage(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.git("init", "-q")

    def git(self, *args):
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *args],
                       cwd=self.root, check=True, capture_output=True)

    def write(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="")
        self.git("add", "-A")

    def run_tool(self, name, *args):
        env = {k: v for k, v in os.environ.items() if k != "PYTHONUTF8"}  # the machine does not decide what is tested
        env["PYTHONIOENCODING"] = "cp1252"
        done = subprocess.run([sys.executable, str(TOOLS / name), *args], cwd=self.root, env=env, capture_output=True)
        return done.returncode, done.stdout.decode("cp1252"), done.stderr.decode("cp1252")

    def finds(self, expected, name, *args):
        code, out, err = self.run_tool(name, *args)
        self.assertNotIn("Traceback", err)
        self.assertEqual(code, 1, out + err)
        self.assertIn(expected, out)

    def test_a_line_that_starts_a_process(self):
        self.write("src/a.rs", f'fn f() {{ Command::new("{ARROW}"); }}\n')
        self.finds(f'src/a.rs:1: starts a process itself: fn f() {{ Command::new("{ESCAPED}"); }}',
                   "check-process-starts.py")

    def test_the_name_of_a_file_with_a_colour(self):
        self.write(f"ui/src/{ARROW}.css", "a { color: #fff; }\n")
        self.finds(f"ui/src/{ESCAPED}.css:1: #fff", "check-color-literals.py")

    def test_the_name_of_a_file_with_the_id_of_a_rule(self):
        rule = "-".join(("GIT", "05"))
        self.write(f"{ARROW}.md", f"see {rule}\n")
        self.finds(f"{ESCAPED}.md:1: names the rule {rule}", "check-rule-ids.py")

    def test_the_name_of_a_file_with_a_control_character(self):
        self.write(f"{ARROW}.md", "a" + chr(1) + "\n")
        self.finds(f"{ESCAPED}.md:1: U+0001", "check-control-chars.py")

    def test_the_schema_of_a_code_reference(self):
        self.write("ref.json", f'{{"schema": "{ARROW}"}}')
        self.finds(f"schema '{ESCAPED}' is not", "check-code-ref.py", "ref.json")

    def test_the_schema_of_an_intent(self):
        self.write("intent.json", f'{{"schema": "{ARROW}"}}')
        self.finds(f"schema '{ESCAPED}' is not", "check-wkd-intent.py", "intent.json")

    def test_a_changed_file_that_makes_a_step_run(self):
        self.write("start.txt", "start\n")
        self.git("commit", "-q", "-m", "start")
        self.write(f"ui/{ARROW}.txt", "changed\n")
        self.git("commit", "-q", "-m", "change")
        code, out, err = self.run_tool("ci-affected.py", "--paths", "ui", "--base", "HEAD^", "--",
                                       sys.executable, "-c", "raise SystemExit(7)")
        self.assertNotIn("Traceback", err)
        self.assertIn(f"ui/{ESCAPED}.txt changed: run", out)
        self.assertEqual(code, 7, "the step ran, its exit code is the one of the gate")


if __name__ == "__main__":
    unittest.main()
