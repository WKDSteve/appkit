"""Tests of check_action_pins.py: python -m unittest discover -s ci-kit -p "test_*.py" """

from __future__ import annotations

import contextlib
import io
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

KIT = Path(__file__).resolve().parent
sys.path.insert(0, str(KIT))

import check_action_pins  # noqa: E402

SHA = "a" * 40
DIGEST = "b" * 64
CI = ".github/workflows/ci.yml"


def refused(*lines: str) -> list[tuple[int, str]]:
    return [hit for hit in check_action_pins.scan("\n".join(lines)) if check_action_pins.foreign_and_loose(hit[1])]


class Scan(unittest.TestCase):
    def test_a_foreign_action_without_its_commit_is_found(self):
        cases = {
            "a tag": ("      - uses: someone/tag@v1", "someone/tag@v1"),
            "a branch": ("        uses: someone/branch@stable # stable", "someone/branch@stable"),
            "a short SHA": ("      - uses: someone/short@abc1234 # v1", "someone/short@abc1234"),
            "41 digits": (f"      - uses: someone/long@{SHA}a", f"someone/long@{SHA}a"),
            "no ref at all": ("      - uses: someone/bare", "someone/bare"),
            "double quotes": ('      - uses: "someone/q@v2" # v2', "someone/q@v2"),
            "single quotes": ("      - uses: 'someone/q@v2'", "someone/q@v2"),
            "a quoted key": ('      - "uses": someone/q@v2', "someone/q@v2"),
            "a flow mapping, first key": ("      - {uses: someone/flow@v2}", "someone/flow@v2"),
            "a flow mapping, later key": ('      - { name: x, uses: "someone/flow@v2" }', "someone/flow@v2"),
            "a reusable workflow": ("    uses: someone/repo/.github/workflows/x.yml@main",
                                    "someone/repo/.github/workflows/x.yml@main"),
            "an image": ("      - uses: docker://alpine:3", "docker://alpine:3"),
            "a CR": ("      - uses: someone/tag@v1\r", "someone/tag@v1"),
            "actions/*": ("      - uses: actions/checkout@v5", "actions/checkout@v5"),
            "our owner with more behind it": ("      - uses: WKDSteve-x/a@v1", "WKDSteve-x/a@v1"),
            "our owner with a letter inside": ("      - uses: WKDStevex/a@v1", "WKDStevex/a@v1"),
            "our owner with more in front": ("      - uses: xWKDSteve/a@v1", "xWKDSteve/a@v1"),
            "our owner as a repository": ("      - uses: someone/WKDSteve@v1", "someone/WKDSteve@v1"),
            "our owner without a repository": ("      - uses: WKDSteve", "WKDSteve"),
            "our owner with a Kelvin sign": ("      - uses: W\u212aDSteve/a@v1", "W\u212aDSteve/a@v1"),
            "a path that leaves the repository": ("      - uses: ../act", "../act"),
            "an anchor": ("      - &step uses: someone/anchored@v1", "someone/anchored@v1"),
        }
        for name, (line, ref) in cases.items():
            with self.subTest(name):
                self.assertEqual(refused(line), [(1, ref)])

    def test_what_yaml_reads_as_part_of_the_reference_is_no_pin(self):
        for tail in ("#main", ",v1", "}x", "]x"):
            with self.subTest(tail):
                self.assertEqual(refused(f"      - uses: evil/a@{SHA}{tail}"), [(1, f"evil/a@{SHA}{tail}")])
        # in a flow collection these characters end the reference
        self.assertEqual(refused(f"      - {{uses: someone/x@{SHA}, name: y}}"), [])
        self.assertEqual(refused(f"      - {{\n uses: someone/x@{SHA}}}"), [])

    def test_a_quote_that_is_not_closed_on_its_line_is_no_pin(self):
        for quote in ('"', "'"):
            with self.subTest(quote):
                lines = (f"      - uses: {quote}someone/two@v1", f"          {quote}")
                self.assertEqual([hit[0] for hit in refused(*lines)], [1])
                below = ("      - uses:", f"          {quote}someone/two@v1", f"          {quote}")
                self.assertEqual([hit[0] for hit in refused(*below)], [1])

    def test_what_stands_behind_a_closing_quote_is_no_pin(self):
        for line in (f"      - uses: 'evil/a@{SHA}''x'", f'      - uses: "evil/a@{SHA}"x',
                     f"      - uses: 'evil/a@{SHA}' x"):
            with self.subTest(line):
                self.assertEqual([hit[0] for hit in refused(line)], [1])
        self.assertEqual(refused(f"      - uses: 'someone/x@{SHA}' # v1"), [])
        self.assertEqual(refused(f'      - {{uses: "someone/x@{SHA}", name: y}}'), [])

    def test_a_blank_that_yaml_does_not_know_is_part_of_the_reference(self):
        for blank in ("\u00a0", "\u2003"):
            with self.subTest(repr(blank)):
                ref = f"evil/a@{SHA}{blank}"
                self.assertEqual(refused(f"      - uses: {ref}"), [(1, ref)])

    def test_a_verbatim_tag_with_a_comma_hides_nothing(self):
        line = "    steps: !<tag:yaml.org,2002:seq> [{uses: someone/x@v1}]"
        self.assertEqual(refused(line), [(1, "someone/x@v1")])

    def test_a_key_behind_an_anchor_or_a_tag_is_read(self):
        cases = {
            "a tag": "      - !!map {uses: someone/x@v1}",
            "a tag before the key": "      - !!str uses: someone/x@v1",
            "an anchor before a collection": "      - &step {uses: someone/x@v1}",
            "an anchor behind a key": "    step: &s {uses: someone/x@v1}",
            "an anchor and a tag": "      - &step !t uses: someone/x@v1",
        }
        for name, line in cases.items():
            with self.subTest(name):
                self.assertEqual(refused(line), [(1, "someone/x@v1")])
        self.assertEqual(refused(f"      - uses: &pin someone/x@{SHA}"), [])

    def test_what_is_pinned_ours_local_or_text_is_left_alone(self):
        cases = {
            "pinned": f"      - uses: someone/x@{SHA} # v1",
            "pinned without a comment": f"      - uses: someone/x@{SHA}",
            "pinned, quoted": f'      - uses: "someone/x@{SHA}"',
            "pinned, flow mapping": f"      - {{ uses: someone/x@{SHA} }}",
            "pinned image": f"      - uses: docker://alpine@sha256:{DIGEST}",
            "our own": "      - uses: WKDSteve/thing@main",
            "our own in another case": "      - uses: wkdSTEVE/thing/sub@v1",
            "local": "      - uses: ./.github/actions/local",
            "a comment": "      # - uses: someone/commented@v1",
            "another key": "      reuses: someone/x@v1",
            "in a value": '      name: "uses: someone/x@v1"',
        }
        for name, line in cases.items():
            with self.subTest(name):
                self.assertEqual(refused(line), [])

    def test_a_block_scalar_is_text_and_the_key_behind_it_is_not(self):
        self.assertEqual(
            refused(
                "      - run: | # writes a workflow",
                "          cat <<EOF",
                "          uses: someone/in-a-script@v1",
                "",
                "          - uses: someone/in-a-script@v1",
                "          EOF",
                "        uses: someone/after@v1",
                "      - name: >-",
                "          uses: someone/folded@v1",
                "      - uses: someone/next@v1",
            ),
            [(7, "someone/after@v1"), (10, "someone/next@v1")],
        )

    def test_other_shapes_of_yaml(self):
        cases = {
            "the value on the next line": (["      - uses:", "          someone/below@v1"], [(1, "someone/below@v1")]),
            "the next line, pinned": (["      - uses:", f"          someone/x@{SHA}"], []),
            "a folded value": (["      - uses: >-", "          someone/folded@v1"], [(1, "someone/folded@v1")]),
            "`uses` as the name of an input": (["  uses:", "    description: what it is used for"], []),
            "a flow sequence": (["    steps: [{ uses: someone/seq@v1 }, {uses: someone/two@v1}]"],
                                [(1, "someone/seq@v1"), (1, "someone/two@v1")]),
            "a flow mapping in one": (["jobs: { a: { uses: someone/deep@v1 } }"], [(1, "someone/deep@v1")]),
            "a flow collection over lines": (["    steps: [", "      { name: x,",
                                              "        id: y, uses: someone/wrapped@v1 }", "    ]"],
                                             [(3, "someone/wrapped@v1")]),
            "behind it a comma is text": (["    with: {a: [b]}", "    run: echo a, uses: someone/x@v1"], []),
            "a comma in a command": (["    run: echo {a}, uses: someone/x@v1"], []),
            "a comma in quotes": (["    with: { a: 'it''s, uses: someone/x@v1' }"], []),
            "a block scalar as list item": (["  args:", "    - |", "      uses: someone/in-a-text@v1",
                                             "    - uses: someone/next@v1"], [(4, "someone/next@v1")]),
            "a block scalar below its key": (["    run:", "      |", "      uses: someone/x@v1"], []),
            "a tag before the indicator": (["    run: !!str |", "      uses: someone/x@v1"], []),
            "a dash ends a block scalar": (["    - |", "      text", "    -", "      uses: someone/after@v1"],
                                           [(4, "someone/after@v1")]),
        }
        for name, (lines, expected) in cases.items():
            with self.subTest(name):
                self.assertEqual(refused(*lines), expected)

    def test_long_lines_of_blanks_are_read_quickly(self):
        started = time.monotonic()
        check_action_pins.scan("\n".join([" " * 20000 + "x", "a:" + " " * 20000 + "x"] * 20))
        self.assertLess(time.monotonic() - started, 5)


class Repo(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="appkit-")
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.git("init", "-q")

    def git(self, *args):
        subprocess.run(["git", "-C", str(self.root), *args], check=True, capture_output=True)

    def write(self, name: str, *lines: str, track=True, end="\n"):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes((end.join(lines) + end).encode("utf-8"))
        if track:
            self.git("add", "-f", "--", name)

    def run_check(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = check_action_pins.main(["--root", str(self.root), *args])
        return code, out.getvalue() + err.getvalue()

    def test_a_clean_repository_says_how_much_it_read(self):
        self.write(CI, "steps:", f"  - uses: actions/checkout@{SHA}", f"  - uses: someone/x@{SHA}")
        self.write("action.yml", "runs:", "  steps:", f"    - uses: someone/y@{SHA}")
        code, said = self.run_check()
        self.assertEqual(code, 0, said)
        self.assertIn("3 `uses:` in 2 files", said)

    def test_every_file_github_can_run_is_read_with_file_and_line(self):
        names = [".github/workflows/a.yml", ".github/workflows/b.yaml", ".github/actions/one/action.yml",
                 "kit/deep/action.yaml", "action.yml"]
        for name in names:
            self.write(name, "steps:", "  - uses: someone/tag@v1", end="\r\n")
        code, said = self.run_check()
        self.assertEqual(code, 1, said)
        for name in names:
            self.assertIn(f"{name}:2: `uses: someone/tag@v1`", said)
        self.assertIn("40 hex digits", said)

    def test_other_files_test_data_and_untracked_files_are_not_read(self):
        self.write(CI, "steps:", f"  - uses: someone/x@{SHA}")
        loose = "  - uses: someone/tag@v1"
        for name in ("README.md", ".github/other.yml", "ci-kit/testdata/ci.yml", "x/testdata/action.yml",
                     "x/fixtures/a/action.yml", "x/.github/workflows/w.yml", ".github/workflows/notes.md"):
            self.write(name, "steps:", loose)
        self.write(".github/workflows/new.yml", "steps:", loose, track=False)
        code, said = self.run_check()
        self.assertEqual(code, 0, said)
        self.assertIn("in 1 files", said)

    def test_test_data_that_a_local_reference_names_is_read(self):
        self.write(CI, "steps:", "  - uses: ./x/testdata/act/")
        self.write("x/testdata/act/action.yml", "steps:", "  - uses: ./y/fixtures/more")
        self.write("y/fixtures/more/action.yaml", "steps:", "  - uses: someone/tag@v1",
                   "  - uses: ./x/testdata/act")
        code, said = self.run_check()
        self.assertEqual(code, 1, said)
        self.assertIn("y/fixtures/more/action.yaml:2:", said)

    def test_what_check_ci_says_of_its_workflow_is_not_said_again(self):
        self.write(CI, "steps:", "  - uses: someone/seen@v1", "  - { uses: someone/flow@v1 }")
        self.write(".github/workflows/other.yml", "steps:", "  - uses: someone/seen@v1")
        code, said = self.run_check("--held", "./" + CI)
        self.assertEqual(code, 1, said)
        self.assertNotIn(f"{CI}:2:", said)
        self.assertIn(f"{CI}:3:", said)  # check_ci reads no flow mapping
        self.assertIn(".github/workflows/other.yml:2:", said)
        self.assertIn(f"{CI}:2:", self.run_check()[1])

    def test_nothing_to_read_and_no_repository_are_not_a_pass(self):
        code, said = self.run_check()
        self.assertEqual(code, 2, said)
        self.assertIn("no workflow and no action file", said)
        (self.root / ".git").rename(self.root / "no-repository")
        os.environ["GIT_CEILING_DIRECTORIES"] = str(self.root.parent)
        self.addCleanup(os.environ.pop, "GIT_CEILING_DIRECTORIES")
        code, said = self.run_check()
        self.assertEqual(code, 2, said)
        self.assertIn("git ls-files", said)


class Action(unittest.TestCase):
    @unittest.skipUnless(shutil.which("pwsh"), "pwsh is not installed")
    def test_the_step_runs_every_check_and_is_red_when_any_of_them_fails(self):
        text = (KIT / "check" / "action.yml").read_text(encoding="utf-8")
        body = re.search(r"^      run: \|\n((?:        .*\n)+)", text, re.M)
        self.assertIsNotNone(body, "no run script of the check")
        scripts = ("check_ci.py", "check_copies.py", "check_action_pins.py")
        with tempfile.TemporaryDirectory(prefix="appkit-") as folder:
            (Path(folder) / "check").mkdir()
            script = Path(folder, "step.ps1")
            script.write_text(body[1].replace("${{ github.action_path }}", str(Path(folder, "check")))
                              + "exit $LASTEXITCODE\n", encoding="utf-8")
            for failing in (None, *scripts):
                with self.subTest(failing=failing):
                    for name in scripts:
                        Path(folder, name).write_text(
                            f"import sys\nprint('ran {name}')\nsys.exit({int(name == failing)})\n", encoding="utf-8")
                    done = subprocess.run(["pwsh", "-NoProfile", "-File", str(script)], capture_output=True, text=True,
                                          env={**os.environ, "WORKFLOW": CI, "PLAN_FILE": "plan"})
                    self.assertEqual(done.returncode, int(failing is not None), done.stdout + done.stderr)
                    for name in scripts:
                        self.assertIn(f"ran {name}", done.stdout)


if __name__ == "__main__":
    unittest.main()
