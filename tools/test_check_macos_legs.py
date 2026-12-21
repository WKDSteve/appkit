"""Tests of tools/check-macos-legs.py and of its use in ci.yml: `python -m unittest discover tools`."""

import importlib.util
import json
import pathlib
import re
import subprocess
import sys
import unittest

TOOL = pathlib.Path(__file__).resolve().parent / "check-macos-legs.py"
WORKFLOW = TOOL.parent.parent / ".github" / "workflows" / "ci.yml"

_spec = importlib.util.spec_from_file_location("check_macos_legs", TOOL)
legs = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(legs)


def job(name="rust (macos-latest)", conclusion="success", runner="GitHub Actions 1", steps=({"name": "x"},)):
    return {"name": name, "conclusion": conclusion, "runner_name": runner, "steps": list(steps)}


class Judge(unittest.TestCase):
    NAME = "rust (macos-latest)"

    def judge(self, *jobs):
        return legs.judge(list(jobs), [self.NAME])

    def test_a_success_passes_silently(self):
        self.assertEqual(self.judge(job()), ([], []))

    def test_a_job_no_runner_took_only_warns(self):
        # As the API reports it (run 49840571388): cancelled, runner_name "" or null, no steps.
        for runner in ("", None):
            failed, warnings = self.judge(job(conclusion="cancelled", runner=runner, steps=()))
            self.assertEqual(failed, [])
            self.assertEqual(len(warnings), 1)

    def test_a_real_failure_and_a_started_cancel_fail(self):
        for bad in (
            job(conclusion="failure"),
            job(conclusion="cancelled"),  # ran into its time limit
            job(conclusion="cancelled", steps=()),  # a runner took it
            job(conclusion="cancelled", runner=""),
            job(conclusion="failure", runner="", steps=()),
            job(conclusion="skipped", runner="", steps=()),
            job(conclusion=None),
        ):
            with self.subTest(job=bad):
                failed, _ = self.judge(bad)
                self.assertEqual(len(failed), 1)

    def test_a_missing_job_fails(self):
        failed, _ = self.judge(job(name="rust (ubuntu-latest)"))
        self.assertEqual(len(failed), 1)

    def test_the_command_line(self):
        def run(args, jobs):
            text = "".join(json.dumps(j) + "\n" for j in jobs)
            return subprocess.run([sys.executable, str(TOOL), *args], input=text, capture_output=True, text=True)

        self.assertEqual(run([self.NAME], [job()]).returncode, 0)
        waited = run([self.NAME], [job(conclusion="cancelled", runner="", steps=())])
        self.assertEqual(waited.returncode, 0)
        self.assertIn("::warning::", waited.stdout)
        red = run([self.NAME], [job(conclusion="failure")])
        self.assertEqual(red.returncode, 1)
        self.assertIn("::error::", red.stdout)
        self.assertEqual(run([], []).returncode, 2)


class TheWorkflow(unittest.TestCase):
    """Every hosted matrix with a macOS leg lets that leg fail without failing the run, and the verdict job names it."""

    def test_every_macos_leg_is_judged(self):
        text = WORKFLOW.read_text(encoding="utf-8").replace("\r\n", "\n")
        blocks = re.split(r"(?m)^(?=  [a-z][a-z0-9-]*:\n)", text.split("\njobs:\n", 1)[1])
        verdict = next(b for b in blocks if b.startswith("  macos-verdict:\n"))
        matrices = [b for b in blocks if re.search(r"(?m)^        os: \[.*macos-latest", b)]
        self.assertEqual(len(matrices), 2)
        for block in matrices:
            key = block.split(":", 1)[0].strip()
            name = re.search(r"(?m)^    name: (.+)$", block).group(1)
            self.assertIn("\n    continue-on-error: ${{ matrix.os == 'macos-latest' }}\n", block, key)
            self.assertRegex(verdict, r"(?m)^    needs: \[.*\b" + re.escape(key) + r"\b", key)
            self.assertIn(f'"{name.replace("${{ matrix.os }}", "macos-latest")}"', verdict, key)
        self.assertIn("\n    if: ${{ always() }}\n", verdict)


if __name__ == "__main__":
    unittest.main()
