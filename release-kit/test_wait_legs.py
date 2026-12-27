"""Tests of wait_legs: when may the rolling build go up, with or without the optional leg.

    python -m unittest discover -s release-kit -p "test_wait_legs.py" -v
"""

from __future__ import annotations

import contextlib
import io
import os
import subprocess
import sys
import tempfile
import unittest
import unittest.mock
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import wait_legs  # noqa: E402

T0 = datetime(2026, 1, 1, 6, 0, tzinfo=timezone.utc)
GRACE = timedelta(minutes=10)
REQUIRED = ["build (windows)", "build (linux)"]
MAC = "build (macos)"


def job(name, status="completed", conclusion="success", runner=7, steps=(1,), done=0):
    return {
        "name": name,
        "status": status,
        "conclusion": conclusion if status == "completed" else None,
        "runner_id": runner,
        "steps": list(steps),
        "completed_at": (T0 + timedelta(minutes=done)).isoformat() if status == "completed" else None,
    }


def queued(name):
    return job(name, status="queued", runner=0, steps=())


def given_up(name):
    return job(name, conclusion="cancelled", runner=0, steps=())


GREEN = [job(REQUIRED[0], done=0), job(REQUIRED[1], done=-20)]


def decide(mac, minutes=0, legs=GREEN):
    jobs = [*legs] + ([mac] if mac else [])
    return wait_legs.decide(jobs, REQUIRED, MAC, T0 + timedelta(minutes=minutes), GRACE)[:2]


class Decide(unittest.TestCase):
    def test_all_green_goes_with_the_mac(self):
        self.assertEqual(decide(job(MAC)), ("go", True))

    def test_a_mac_without_a_runner_is_waited_for_until_the_grace_is_over(self):
        self.assertEqual(decide(queued(MAC), minutes=9), ("wait", False))
        self.assertEqual(decide(queued(MAC), minutes=10), ("go", False))

    def test_the_grace_starts_when_the_last_required_leg_is_done(self):
        legs = [job(REQUIRED[0], done=30), job(REQUIRED[1], done=0)]
        self.assertEqual(decide(queued(MAC), minutes=39, legs=legs), ("wait", False))
        self.assertEqual(decide(queued(MAC), minutes=40, legs=legs), ("go", False))

    def test_a_mac_that_has_a_runner_is_waited_for_to_its_end(self):
        running = job(MAC, status="in_progress", steps=())
        self.assertEqual(decide(running, minutes=500), ("wait", False))

    def test_a_given_up_mac_goes_without_it_at_once(self):
        self.assertEqual(decide(given_up(MAC)), ("go", False))

    def test_a_mac_that_ran_and_is_not_green_stops(self):
        self.assertEqual(decide(job(MAC, conclusion="failure"))[0], "stop")
        # cancelled by its time limit: it had a runner and steps
        self.assertEqual(decide(job(MAC, conclusion="cancelled"))[0], "stop")

    def test_a_required_leg_that_is_not_green_stops_even_while_others_run(self):
        legs = [job(REQUIRED[0], conclusion="failure"), queued(REQUIRED[1])]
        self.assertEqual(decide(job(MAC), legs=legs)[0], "stop")

    def test_waits_for_the_required_legs_and_for_jobs_not_listed_yet(self):
        legs = [job(REQUIRED[0]), queued(REQUIRED[1])]
        self.assertEqual(decide(job(MAC), legs=legs), ("wait", False))
        self.assertEqual(decide(queued(MAC), minutes=999, legs=legs), ("wait", False))
        self.assertEqual(decide(None, minutes=999), ("wait", False))

    def test_two_jobs_of_one_name_stop(self):
        self.assertEqual(decide(job(MAC), legs=[*GREEN, job(MAC)])[0], "stop")


class Run(unittest.TestCase):
    def run_main(self, answers, **extra):
        clock = [T0]
        answers = list(answers)

        def fetch(repo, run):
            answer = answers.pop(0) if len(answers) > 1 else answers[0]
            if isinstance(answer, Exception):
                raise answer
            return answer

        def sleep(seconds):
            clock[0] += timedelta(seconds=seconds)

        argv = ["--repo", "o/n", "--run", "1", "--optional", MAC]
        for name in REQUIRED:
            argv += ["--required", name]
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "out"
            said = io.StringIO()
            with unittest.mock.patch.dict(os.environ, {"GITHUB_OUTPUT": str(output)}), contextlib.redirect_stdout(said):
                code = wait_legs.main(argv, fetch=fetch, sleep=sleep, clock=lambda: clock[0], **extra)
            text = output.read_text(encoding="utf-8") if output.exists() else ""
        return code, text, said.getvalue(), clock[0] - T0

    def test_goes_without_the_mac_after_the_grace_and_says_so(self):
        code, output, _, waited = self.run_main([[*GREEN, queued(MAC)]])
        self.assertEqual((code, output), (0, "optional=false\n"))
        self.assertEqual(waited, GRACE)

    def test_takes_the_required_names_as_lines_too(self):
        with contextlib.redirect_stdout(io.StringIO()):
            code = wait_legs.main(
                ["--repo", "o/n", "--run", "1", "--optional", MAC, "--required", "\n".join(REQUIRED) + "\n"],
                fetch=lambda repo, run: [*GREEN, job(MAC)],
            )
        self.assertEqual(code, 0)

    def test_writes_true_for_a_green_mac(self):
        code, output, _, _ = self.run_main([[*GREEN, queued(MAC)], [*GREEN, job(MAC)]])
        self.assertEqual((code, output), (0, "optional=true\n"))

    def test_a_failed_read_is_made_again(self):
        error = subprocess.CalledProcessError(1, "gh", stderr="HTTP 502")
        code, _, said, _ = self.run_main([error, [*GREEN, job(MAC)]])
        self.assertEqual(code, 0)
        self.assertIn("HTTP 502", said)

    def test_reads_that_keep_failing_are_red_and_publish_nothing(self):
        code, output, _, _ = self.run_main([subprocess.CalledProcessError(1, "gh", stderr="HTTP 500")])
        self.assertEqual((code, output), (1, ""))

    def test_a_leg_that_never_ends_is_red_after_the_time_in_all(self):
        code, output, said, waited = self.run_main([[*GREEN, job(MAC, status="in_progress")]])
        self.assertEqual((code, output), (1, ""))
        self.assertIn("no decision after", said)
        self.assertEqual(waited, timedelta(minutes=180))


if __name__ == "__main__":
    unittest.main()
