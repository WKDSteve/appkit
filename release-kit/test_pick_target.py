"""Tests of pick_target.pick: which commit the rolling build `latest` is made from.

    python -m unittest discover -s release-kit -p "test_*.py" -v
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import sys
import unittest
import unittest.mock
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import pick_target  # noqa: E402


def c(n: int) -> str:
    return f"{n:040x}"


# The branch, newest first: c(5) is the tip.
BRANCH = [c(5), c(4), c(3), c(2), c(1)]


def descendant(old: str, new: str) -> bool:
    """On BRANCH a commit is a descendant of every older one (a line of history)."""
    return BRANCH.index(new) <= BRANCH.index(old)


class Pick(unittest.TestCase):
    def test_red_tip_builds_the_green_commit_before_it(self):
        target, _ = pick_target.pick(BRANCH, {c(4), c(2)}, c(2), descendant)
        self.assertEqual(target, c(4))

    def test_running_tip_counts_as_not_green(self):
        # c(5) has no finished run yet: the newest green one is built, not nothing.
        target, _ = pick_target.pick(BRANCH, {c(3)}, None, descendant)
        self.assertEqual(target, c(3))

    def test_green_tip_is_built(self):
        target, _ = pick_target.pick(BRANCH, {c(5), c(4)}, c(3), descendant)
        self.assertEqual(target, c(5))

    def test_descendant_still_in_ci_builds_nothing(self):
        target, why = pick_target.pick(BRANCH, {c(3)}, c(2), descendant, open_runs={c(5)})
        self.assertIsNone(target)
        self.assertIn("still in CI", why)

    def test_open_run_of_an_older_commit_does_not_wait(self):
        # c(2) is re-run (in progress) while c(4) is green: c(2) is no descendant of c(4).
        target, _ = pick_target.pick(BRANCH, {c(4), c(2)}, c(1), descendant, open_runs={c(2), c(4)})
        self.assertEqual(target, c(4))

    def test_open_run_that_is_no_descendant_does_not_wait(self):
        # A newer commit in the list that does not descend from the target (a merged side line) is not waited for.
        target, _ = pick_target.pick(BRANCH, {c(3)}, c(2), lambda old, new: new != c(5) and descendant(old, new),
                                     open_runs={c(5)})
        self.assertEqual(target, c(3))

    def test_already_built_builds_nothing(self):
        target, why = pick_target.pick(BRANCH, {c(5)}, c(5), descendant)
        self.assertIsNone(target)
        self.assertIn("built already", why)

    def test_target_older_than_latest_builds_nothing(self):
        # latest is at c(4) (built from an earlier decision); the only green commit now is older.
        target, why = pick_target.pick(BRANCH, {c(2)}, c(4), descendant)
        self.assertIsNone(target)
        self.assertIn("only moves forward", why)

    def test_no_green_commit_builds_nothing(self):
        target, _ = pick_target.pick(BRANCH, set(), c(2), descendant)
        self.assertIsNone(target)

    def test_first_build_needs_no_ancestry(self):
        def never(_old: str, _new: str) -> bool:
            raise AssertionError("no built commit: nothing to compare with")

        target, _ = pick_target.pick(BRANCH, {c(3)}, None, never)
        self.assertEqual(target, c(3))

    def test_requested_green_commit_may_be_older_than_the_newest_green(self):
        target, _ = pick_target.pick(BRANCH, {c(4), c(3)}, c(2), descendant, requested=c(3))
        self.assertEqual(target, c(3))

    def test_requested_commit_can_rebuild_the_built_one(self):
        target, _ = pick_target.pick(BRANCH, {c(3)}, c(3), descendant, requested=c(3))
        self.assertEqual(target, c(3))

    def test_requested_red_commit_is_refused(self):
        target, why = pick_target.pick(BRANCH, {c(3)}, c(2), descendant, requested=c(4))
        self.assertIsNone(target)
        self.assertIn("no green CI run", why)

    def test_requested_commit_still_only_moves_forward(self):
        target, _ = pick_target.pick(BRANCH, {c(2), c(4)}, c(4), descendant, requested=c(2))
        self.assertIsNone(target)

    def test_requested_commit_off_the_branch_is_refused(self):
        target, _ = pick_target.pick(BRANCH, {c(9)}, None, descendant, requested=c(9))
        self.assertIsNone(target)


NOW = datetime(2026, 11, 22, 12, 0, 0, tzinfo=timezone.utc)


def ago(days: float) -> datetime:
    return NOW - timedelta(days=days)


class Incomplete(unittest.TestCase):
    OLD, NEW = "a" * 40, "b" * 40

    def test_a_kept_or_missing_file_makes_a_build_incomplete(self):
        whole = {"commit": self.NEW, "files": {"x": {"commit": self.NEW}}}
        self.assertFalse(pick_target.incomplete(whole))
        self.assertFalse(pick_target.incomplete({"commit": self.NEW}), "a build from before the record")
        self.assertFalse(pick_target.incomplete(None))
        self.assertTrue(pick_target.incomplete({"commit": self.NEW, "files": {"x": {"commit": self.OLD}}}))
        self.assertTrue(pick_target.incomplete(dict(whole, missing=["mac"])))

    def test_an_incomplete_build_is_built_again_and_still_only_moves_forward(self):
        same = lambda a, b: a == b
        args = ([self.NEW], [self.NEW], self.NEW, same)
        self.assertEqual(pick_target.pick(*args)[0], None)
        self.assertEqual(pick_target.pick(*args, lacks=True)[0], self.NEW)
        self.assertEqual(pick_target.pick_nightly([self.NEW], self.NEW, same, lacks=True)[0], self.NEW)
        older = pick_target.pick([self.NEW, self.OLD], [self.OLD], self.NEW, same, lacks=True)
        self.assertEqual(older[0], None, "never an older commit")


class Nightly(unittest.TestCase):
    def test_builds_the_tip_even_when_it_is_not_green(self):
        target, _ = pick_target.pick_nightly(BRANCH, c(3), descendant)
        self.assertEqual(target, c(5))

    def test_builds_nothing_when_the_tip_is_built(self):
        target, why = pick_target.pick_nightly(BRANCH, c(5), descendant)
        self.assertIsNone(target)
        self.assertIn("built already", why)

    def test_only_moves_forward(self):
        # nightly is at a commit the branch no longer descends from (the tip is behind it)
        target, why = pick_target.pick_nightly(BRANCH, c(9), lambda old, new: False)
        self.assertIsNone(target)
        self.assertIn("only moves forward", why)

    def test_first_build_needs_no_ancestry(self):
        target, _ = pick_target.pick_nightly(BRANCH, None, descendant)
        self.assertEqual(target, c(5))

    def test_requested_commit_must_be_on_the_branch(self):
        target, _ = pick_target.pick_nightly(BRANCH, c(1), descendant, requested=c(9))
        self.assertIsNone(target)


class Stable(unittest.TestCase):
    def pick(self, latest, built=None, red=False, bug=False, requested=None, green=(c(5), c(4))):
        return pick_target.pick_stable(BRANCH, green, latest, built, descendant, NOW, red, bug, requested)

    def test_takes_latest_after_fourteen_days(self):
        target, _ = self.pick((c(4), ago(14)), built=c(2))
        self.assertEqual(target, c(4))

    def test_waits_while_latest_is_younger(self):
        target, why = self.pick((c(4), ago(13.9)), built=c(2))
        self.assertIsNone(target)
        self.assertIn("less than 14 days", why)

    def test_a_red_ci_since_stops_it(self):
        target, why = self.pick((c(4), ago(20)), built=c(2), red=True)
        self.assertIsNone(target)
        self.assertIn("turned red", why)

    def test_a_bug_since_stops_it(self):
        target, why = self.pick((c(4), ago(20)), built=c(2), bug=True)
        self.assertIsNone(target)
        self.assertIn("bug", why)

    def test_nothing_new_when_stable_is_there(self):
        target, why = self.pick((c(4), ago(20)), built=c(4))
        self.assertIsNone(target)
        self.assertIn("built already", why)

    def test_only_moves_forward(self):
        target, why = self.pick((c(2), ago(20)), built=c(4))
        self.assertIsNone(target)
        self.assertIn("only moves forward", why)

    def test_no_latest_builds_nothing(self):
        target, _ = self.pick(None)
        self.assertIsNone(target)

    def test_by_hand_skips_the_age_and_the_checks(self):
        target, _ = self.pick((c(4), ago(1)), built=c(2), red=True, bug=True, requested=c(4))
        self.assertEqual(target, c(4))

    def test_by_hand_needs_a_green_commit(self):
        target, why = self.pick((c(4), ago(20)), built=c(2), requested=c(3))
        self.assertIsNone(target)
        self.assertIn("no green CI run", why)

    def test_by_hand_only_moves_forward(self):
        target, _ = self.pick((c(4), ago(20)), built=c(4), requested=c(5), green=(c(5), c(2)))
        self.assertEqual(target, c(5))
        target, _ = self.pick((c(4), ago(20)), built=c(4), requested=c(2), green=(c(5), c(2)))
        self.assertIsNone(target)


class Channels(unittest.TestCase):
    def test_the_three_channels_are_named_once(self):
        self.assertEqual(pick_target.CHANNELS, ("latest", "nightly", "stable"))


if __name__ == "__main__":
    unittest.main()


class CiRunsQuery(unittest.TestCase):
    """The query for the CI runs of a branch."""

    def test_the_query_does_not_filter_by_status(self):
        # GitHub's `status=completed` filter leaves out a run that is completed and green (seen on 2026-11-24:
        # tasks-desktop 6ef892c was missing, so the rolling build took an older green commit). A run
        # with a conclusion is completed, so the conclusion alone decides.
        url = pick_target.ci_runs_url("o/r", "ci.yml", "main")
        self.assertNotIn("status=", url)
        self.assertIn("event=push", url)
        self.assertIn("branch=main", url)
        self.assertIn("workflows/ci.yml/runs", url)


# The answer of gh is UTF-8 whatever the code page of the machine: a commit message with a sign outside cp1252 ("●",
# tasks-desktop 270dcbe) broke the rolling build of every app of the kit on the Windows runner (UnicodeDecodeError).
# The child runs without the UTF-8 mode and, on Linux, in the C locale, as the runner's Python does; only the program
# that gh() starts is swapped for one that prints the answer as bytes, the arguments of subprocess.run stay its own.
CHILD = r"""
import subprocess, sys
sys.path.insert(0, sys.argv[1])
import pick_target
real = subprocess.run
fake = [sys.executable, "-c", "import sys; sys.stdout.buffer.write('{\"message\": \"\u25cfPlan\"}'.encode('utf-8'))"]
subprocess.run = lambda args, **kw: real(fake + list(args[1:]), **kw)
out = pick_target.gh("api", "repos/o/r/commits")
sys.stdout.buffer.write(out.encode("utf-8"))
"""


class GhOutput(unittest.TestCase):
    def test_reads_the_answer_as_utf_8_in_any_code_page(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith(("PYTHONUTF8", "PYTHONIOENCODING", "LC_", "LANG"))}
        env.update({"PYTHONUTF8": "0", "PYTHONCOERCECLOCALE": "0", "LC_ALL": "C"})
        here = str(Path(__file__).resolve().parent)
        done = subprocess.run([sys.executable, "-c", CHILD, here], capture_output=True, env=env, check=False)
        self.assertEqual(done.returncode, 0, done.stderr.decode("utf-8", "replace"))
        self.assertEqual(done.stdout.decode("utf-8"), '{"message": "\u25cfPlan"}')


def failed(text: str) -> subprocess.CalledProcessError:
    return subprocess.CalledProcessError(1, "gh", output="", stderr=text)


class GhFailure(unittest.TestCase):
    """A failed gh call is logged with gh's text and made once more; the second failure makes the run red."""

    def run_gh(self, *answers, call=lambda: pick_target.gh("api", "repos/o/r/commits")):
        """`call` with subprocess.run answering `answers` in turn (a string: stdout, an exception: a failure)."""
        log = io.StringIO()
        with unittest.mock.patch.object(pick_target.subprocess, "run") as run, \
                unittest.mock.patch.object(pick_target, "RETRY_WAIT", 0, create=True), \
                contextlib.redirect_stderr(log):
            run.side_effect = [a if isinstance(a, BaseException) else subprocess.CompletedProcess([], 0, a, "")
                               for a in answers]
            try:
                result = call()
            except subprocess.CalledProcessError as e:
                result = e
        return result, run.call_count, log.getvalue()

    def test_one_failure_is_logged_and_the_call_made_again(self):
        result, calls, log = self.run_gh(failed("gh: Bad gateway (HTTP 502)"), "answer")
        self.assertEqual((result, calls), ("answer", 2))
        self.assertIn("gh: Bad gateway (HTTP 502)", log)
        self.assertIn("api repos/o/r/commits", log)

    def test_the_second_failure_is_raised_and_there_is_no_third_call(self):
        result, calls, log = self.run_gh(failed("first words"), failed("second words"), "never")
        self.assertIsInstance(result, subprocess.CalledProcessError)
        self.assertEqual(calls, 2)
        self.assertIn("first words", log)
        self.assertIn("second words", log)

    def test_a_failure_that_stays_ends_the_program_red_with_the_text(self):
        here = str(Path(__file__).resolve().parent)
        child = (
            "import subprocess, sys\n"
            "sys.path.insert(0, sys.argv[1])\n"
            "import pick_target\n"
            "pick_target.RETRY_WAIT = 0\n"
            "real = subprocess.run\n"
            "fake = [sys.executable, '-c', 'import sys; sys.exit(\"gh: words of gh (HTTP 500)\")']\n"
            "subprocess.run = lambda args, **kw: real(fake, **kw)\n"
            "sys.exit(pick_target.main(['--repo', 'o/r']))\n"
        )
        done = subprocess.run([sys.executable, "-c", child, here], capture_output=True, text=True, check=False)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("failed with exit code 1: gh: words of gh (HTTP 500)", done.stderr)
        self.assertEqual(done.stdout, "")

    def test_no_release_and_no_version_json_are_answers(self):
        for text in ("release not found", "no assets match the file pattern", "no assets to download"):
            with self.subTest(text=text):
                result, _, _ = self.run_gh(failed(text), failed(text),
                                           call=lambda: pick_target.release_version("o/r", "latest"))
                self.assertIsNone(result)

    def test_a_release_that_cannot_be_read_is_not_taken_for_no_build(self):
        result, calls, _ = self.run_gh(failed("HTTP 502"), failed("HTTP 502"),
                                       call=lambda: pick_target.release_version("o/r", "latest"))
        self.assertIsInstance(result, subprocess.CalledProcessError)
        self.assertEqual(calls, 2)


class GhFailureInMain(unittest.TestCase):
    """What main() makes of a gh call that failed twice: only the answers that are facts let the run go on."""

    def decide(self, channel: str, broken: str, text: str) -> str:
        """main() for `channel` with every call whose arguments hold `broken` failing with `text`."""

        def gh(*args: str) -> str:
            line = " ".join(args)
            if broken in line:
                raise failed(text)
            if args[:2] == ("release", "download"):
                tag = args[2]
                # The channel of the run is behind the green c(3), so a compare is asked for.
                commit = c(1) if tag == "stable" else c(3) if channel == "stable" else c(2)
                return json.dumps({"commit": commit, "channel": tag, "date": "2000-01-01T00:00:00Z"})
            if "/commits?" in line:
                return json.dumps([{"sha": s} for s in BRANCH])
            if "/actions/workflows/" in line:
                return json.dumps({"workflow_runs": [{"head_sha": c(3), "status": "completed",
                                                      "conclusion": "success",
                                                      "created_at": "2000-01-01T00:00:00Z"}]})
            if "/compare/" in line:
                return "ahead\n"
            return ""  # the issues labelled bug: none

        out = io.StringIO()
        with unittest.mock.patch.object(pick_target, "gh", gh), contextlib.redirect_stdout(out):
            self.assertEqual(pick_target.main(["--repo", "o/r", "--channel", channel, "--channels", "latest stable"]), 0)
        return dict(line.split("=", 1) for line in out.getvalue().splitlines())["target"]

    def test_an_unknown_built_commit_is_not_moved_from(self):
        self.assertEqual(self.decide("latest", "/compare/", "gh: Not Found (HTTP 404)"), "")

    def test_a_compare_that_fails_otherwise_is_red(self):
        with self.assertRaises(subprocess.CalledProcessError):
            self.decide("latest", "/compare/", "gh: Server Error (HTTP 500)")

    def test_issues_switched_off_let_stable_go_on(self):
        self.assertEqual(self.decide("stable", "/issues?", "gh: Issues are disabled (HTTP 410)"), c(3))

    def test_issues_that_cannot_be_read_are_red(self):
        with self.assertRaises(subprocess.CalledProcessError):
            self.decide("stable", "/issues?", "gh: Resource not accessible by integration (HTTP 403)")
