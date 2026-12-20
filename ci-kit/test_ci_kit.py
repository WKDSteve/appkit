"""Tests of the CI kit: the plan file, the answer of `testing ci reuse`, the guard of the workflow shape, the lock.

    python -m unittest discover -s ci-kit -p "test_*.py" -v
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import unittest.mock
import zipfile
from pathlib import Path

KIT = Path(__file__).resolve().parent
sys.path.insert(0, str(KIT))

import check_ci  # noqa: E402
import ci_plan  # noqa: E402
import nvim_lock  # noqa: E402

SHA = "a" * 40
OTHER = "b" * 40

PLAN = """
# paths of every job, named once
visibility: public
@common = tools,.github
@hub = @common, crates, ui
ui = @common,ui
rust = @hub
browser x2 = @hub
hygiene =
"""

WORKFLOW = f"""\
name: ci
on:
  push:
    branches: [main]
permissions:
  contents: read
concurrency:
  group: ci
  cancel-in-progress: true
jobs:
  plan:
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@{SHA} # v6
      - id: plan
        uses: WKDSteve/appkit/ci-kit/plan@{SHA} # v0.88.0
  hygiene:
    needs: plan
    if: ${{{{ fromJSON(needs.plan.outputs.results).hygiene != 'reuse' }}}}
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - uses: WKDSteve/appkit/ci-kit/check@{SHA} # v0.88.0
  ui:
    needs: plan
    if: ${{{{ fromJSON(needs.plan.outputs.results).ui != 'reuse' }}}}
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    steps:
      - run: echo ui
  rust:
    needs: [plan, hygiene]
    if: ${{{{ fromJSON(needs.plan.outputs.results).rust != 'reuse' }}}}
    runs-on: windows-2025
    timeout-minutes: 45
    steps:
      - run: echo rust
  browser:
    needs:
      - plan
      - rust
    if: ${{{{ fromJSON(needs.plan.outputs.results).browser != 'reuse' }}}}
    runs-on: windows-2025
    timeout-minutes: 30
    steps:
      - run: echo browser
"""


def findings(workflow: str = WORKFLOW, plan_text: str = PLAN) -> tuple[list[str], list[str]]:
    return check_ci.check(workflow, ci_plan.parse(plan_text))


class PlanFile(unittest.TestCase):
    def test_groups_expand_and_a_split_job_gets_parts(self):
        plan = ci_plan.parse(PLAN)
        by_key = {job.key: job for job in plan.jobs}
        self.assertEqual(by_key["rust"].paths, ["tools", ".github", "crates", "ui"])
        self.assertEqual(by_key["browser"].parts, 2)
        self.assertEqual(by_key["hygiene"].paths, [])

    def test_the_arguments_of_testing_ci_reuse_match_the_reference_workflow(self):
        # tasks-desktop spelled: --job=ui=<paths> ... --job=browser1=<paths> --name=browser1:browser (1/4) ... --job=hygiene=
        plan = ci_plan.parse(PLAN)
        self.assertEqual(
            ci_plan.reuse_arguments(plan),
            [
                "--job=ui=tools,.github,ui",
                "--job=rust=tools,.github,crates,ui",
                "--job=browser1=tools,.github,crates,ui",
                "--name=browser1:browser (1/2)",
                "--job=browser2=tools,.github,crates,ui",
                "--name=browser2:browser (2/2)",
                "--job=hygiene=",
            ],
        )

    def test_a_wrong_file_is_an_error_not_a_guess(self):
        for text, why in [
            ("ui = @missing\n", "is not defined"),
            ("@a = @b\n@b = @a\nui = @a\n", "contains itself"),
            ("ui = a\nui = b\n", "listed twice"),
            ("visibility: secret\nui = a\n", "public or private"),
            ("what is this\n", "not a group"),
            ("# only a comment\n", "names no job"),
            ("browser x2 = a\nbrowser1 = a\n", "same key"),
            ("ui = a b\n", "space"),
        ]:
            with self.subTest(text=text), self.assertRaisesRegex(ci_plan.PlanError, why):
                ci_plan.parse(text)

    def test_results_say_run_unless_the_plan_said_reuse(self):
        plan = ci_plan.parse(PLAN)
        out, parts = ci_plan.results(plan, {"ui": "reuse", "browser1": "reuse", "browser2": "run"})
        self.assertEqual(out, {"ui": "reuse", "rust": "run", "browser": "run", "hygiene": "run"})
        self.assertEqual(parts, {"browser": [2]})
        out, parts = ci_plan.results(plan, {"browser1": "reuse", "browser2": "reuse"})
        self.assertEqual((out["browser"], parts["browser"]), ("reuse", []))
        # nothing known (the reuse step failed): everything runs
        out, parts = ci_plan.results(plan, {})
        self.assertEqual(set(out.values()), {"run"})
        self.assertEqual(parts, {"browser": [1, 2]})

    def test_finish_writes_both_outputs_and_survives_broken_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            plan_file, out_file = Path(tmp, "plan.txt"), Path(tmp, "out.txt")
            plan_file.write_text(PLAN, encoding="utf-8")
            for given in ('{"ui":"reuse"}', "not json", "[1]", ""):
                out_file.write_text("", encoding="utf-8")
                env = {"GITHUB_OUTPUT": str(out_file), "REUSE_OUTPUTS": given}
                with unittest.mock.patch.dict(os.environ, env), unittest.mock.patch("sys.stdout", io.StringIO()):
                    self.assertEqual(ci_plan.main(["finish", "--plan-file", str(plan_file)]), 0)
                lines = dict(line.split("=", 1) for line in out_file.read_text(encoding="utf-8").splitlines())
                self.assertEqual(set(lines), {"results", "parts"})
                self.assertEqual(json.loads(lines["results"])["ui"], "reuse" if given.startswith('{"ui"') else "run")

    def test_a_wrong_plan_file_fails_the_action_with_exit_2(self):
        with tempfile.TemporaryDirectory() as tmp:
            plan_file = Path(tmp, "plan.txt")
            plan_file.write_text("ui = @nope\n", encoding="utf-8")
            with unittest.mock.patch("sys.stderr", io.StringIO()):
                self.assertEqual(ci_plan.main(["finish", "--plan-file", str(plan_file)]), 2)


class Guard(unittest.TestCase):
    def test_the_good_workflow_passes(self):
        errors, warnings = findings()
        self.assertEqual((errors, warnings), ([], []))

    def assert_finding(self, workflow: str, text: str, plan_text: str = PLAN):
        errors, _ = findings(workflow, plan_text)
        self.assertTrue(any(re.search(text, line) for line in errors), f"{text!r} not in {errors}")

    def test_an_action_on_a_tag_is_refused(self):
        self.assert_finding(WORKFLOW.replace(f"actions/checkout@{SHA}", "actions/checkout@v6"), "not pinned to a commit")

    def test_two_commits_of_the_kit_are_refused(self):
        self.assert_finding(WORKFLOW.replace(f"ci-kit/check@{SHA}", f"ci-kit/check@{OTHER}"), "more than one commit")

    def test_a_job_that_does_not_wait_for_the_plan_is_refused(self):
        self.assert_finding(WORKFLOW.replace("    needs: plan\n    if: ${{ fromJSON(needs.plan.outputs.results).ui", "    if: ${{ fromJSON(needs.plan.outputs.results).ui"), "`ui` does not say")
        self.assert_finding(WORKFLOW.replace("needs: [plan, hygiene]", "needs: [hygiene]"), "`rust` does not say")
        self.assert_finding(WORKFLOW.replace("      - plan\n      - rust", "      - rust"), "`browser` does not say")

    def test_a_job_that_ignores_the_answer_of_the_plan_is_refused(self):
        self.assert_finding(WORKFLOW.replace("if: ${{ fromJSON(needs.plan.outputs.results).ui != 'reuse' }}\n", ""), "`ui` has no `if:`")

    def test_a_job_of_the_plan_file_the_workflow_lacks_is_refused(self):
        self.assert_finding(WORKFLOW, "names the job `docs`", PLAN + "docs = docs\n")

    def test_a_missing_plan_job_is_refused(self):
        self.assert_finding(WORKFLOW.replace("ci-kit/plan@", "ci-kit/other@"), "does not use WKDSteve/appkit/ci-kit/plan")

    def test_permissions_concurrency_and_timeouts_are_required(self):
        self.assert_finding(WORKFLOW.replace("permissions:\n  contents: read\n", ""), "permissions")
        self.assert_finding(WORKFLOW.replace("concurrency:\n  group: ci\n  cancel-in-progress: true\n", ""), "concurrency")
        self.assert_finding(WORKFLOW.replace("    timeout-minutes: 15\n", ""), "`ui` has no `timeout-minutes")

    def test_fromjson_over_a_member_of_parts_is_refused(self):
        # Run 46311624033 of tasks-desktop: the matrix failed to evaluate and GitHub left the browser jobs out silently.
        self.assert_finding(
            WORKFLOW + "    strategy:\n      matrix:\n        part: ${{ fromJSON(fromJSON(needs.plan.outputs.parts).browser) }}\n",
            re.escape("fromJSON(fromJSON"),
        )

    def test_always_and_tar_into_grep_q_are_refused_but_not_in_a_comment(self):
        self.assert_finding(WORKFLOW + "      - if: always()\n        run: x\n", "always")
        self.assert_finding(WORKFLOW + "      - run: tar -tzf a.tgz | grep -q file\n", "SIGPIPE")
        self.assert_finding(WORKFLOW + "      - run: tar -tf a.tar | grep -qx file\n", "SIGPIPE")
        self.assertEqual(findings(WORKFLOW + "      # never always() and never tar -tzf x | grep -q y\n")[0], [])

    def test_a_pull_request_trigger_with_a_self_hosted_job_is_refused(self):
        hosted_pr = WORKFLOW.replace("on:\n  push:", "on:\n  pull_request:\n  push:")
        self.assertEqual(findings(hosted_pr)[0], [])
        self_hosted = hosted_pr.replace("runs-on: windows-2025\n    timeout-minutes: 45", "runs-on: [self-hosted, windows]\n    timeout-minutes: 45")
        self.assert_finding(self_hosted, "pull_request")
        # a push-only workflow with a self-hosted job is the old CI of the apps and stays allowed
        self.assertEqual(findings(WORKFLOW.replace("runs-on: windows-2025\n    timeout-minutes: 45", "runs-on: [self-hosted, windows]\n    timeout-minutes: 45"))[0], [])

    def test_private_means_no_hosted_runner(self):
        self.assert_finding(WORKFLOW, "hosted runner `ubuntu-24.04`", PLAN.replace("public", "private"))
        self.assert_finding(WORKFLOW, "hosted runner `windows-2025`", PLAN.replace("public", "private"))
        private_ok = WORKFLOW.replace("ubuntu-24.04", "[self-hosted, windows]").replace("windows-2025", "[self-hosted, windows]")
        self.assertEqual(findings(private_ok, PLAN.replace("public", "private"))[0], [])

    def test_many_actions_on_a_self_hosted_job_warn(self):
        many = WORKFLOW.replace(
            "runs-on: windows-2025\n    timeout-minutes: 45\n    steps:\n      - run: echo rust",
            "runs-on: [self-hosted, windows]\n    timeout-minutes: 45\n    steps:\n"
            + "".join(f"      - uses: actions/checkout@{SHA}\n" for _ in range(4)),
        )
        errors, warnings = findings(many)
        self.assertEqual(errors, [])
        self.assertTrue(any("`rust` uses 4 actions" in line for line in warnings), warnings)

    def test_the_cli_exit_codes(self):
        with tempfile.TemporaryDirectory() as tmp:
            workflow, plan_file = Path(tmp, "ci.yml"), Path(tmp, "plan.txt")
            plan_file.write_text(PLAN, encoding="utf-8")
            workflow.write_text(WORKFLOW, encoding="utf-8")
            with unittest.mock.patch("sys.stdout", io.StringIO()):
                self.assertEqual(check_ci.main(["--workflow", str(workflow), "--plan-file", str(plan_file)]), 0)
                workflow.write_text(WORKFLOW.replace(SHA, "v1"), encoding="utf-8")
                self.assertEqual(check_ci.main(["--workflow", str(workflow), "--plan-file", str(plan_file)]), 1)
                plan_file.write_text("ui = @x\n", encoding="utf-8")
                self.assertEqual(check_ci.main(["--workflow", str(workflow), "--plan-file", str(plan_file)]), 1)
            with unittest.mock.patch("sys.stderr", io.StringIO()):
                self.assertEqual(check_ci.main(["--workflow", str(Path(tmp, "none.yml")), "--plan-file", str(plan_file)]), 2)


class KitFiles(unittest.TestCase):
    """The kit's own actions follow its own rules."""

    def test_the_fixture_of_the_live_job_holds_the_shape_and_names_the_same_jobs(self):
        plan = ci_plan.parse((KIT / "testdata" / "ci-plan.txt").read_text(encoding="utf-8"))
        errors, warnings = check_ci.check((KIT / "testdata" / "ci.yml").read_text(encoding="utf-8"), plan)
        self.assertEqual((errors, warnings), ([], []))

    def test_every_action_the_kit_uses_is_pinned_to_a_commit(self):
        for path in KIT.glob("*/action.yml"):
            for ref in check_ci.USES.findall(path.read_text(encoding="utf-8")):
                with self.subTest(path=path.name, ref=ref):
                    self.assertRegex(ref, r"@[0-9a-f]{40}$")

    def test_the_manifest_of_every_action_is_valid_yaml_in_the_places_github_parses_strictly(self):
        # A plain scalar with ": " (`description: ... path: <folder> ...`) is "Mapping values are not allowed": the runner
        # refuses the whole action. No YAML library is needed to see it on the header lines.
        for path in KIT.glob("*/action.yml"):
            for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                match = re.match(r"^(?:name|description):\s+([^\"'\s].*)$", line)
                if match:
                    with self.subTest(path=path.parent.name, line=number):
                        self.assertNotIn(": ", match.group(1))
                        self.assertNotRegex(match.group(1), r"\s#")

    def test_the_lock_age_cache_is_saved_only_after_a_check_that_went_through(self):
        # A check that stopped half way keeps the dates it found; saved under the key of Cargo.lock, that half cache
        # would be a hit for every later run and never be completed.
        text = (KIT / "lock-age" / "action.yml").read_text(encoding="utf-8")
        save = re.search(r"^    - if: (.*)\n      uses: actions/cache/save@", text, re.M)
        self.assertIsNotNone(save, "the cache is not saved behind a condition")
        self.assertIn("steps.check.outcome == 'success'", save.group(1))
        self.assertNotIn("!= 'skipped'", save.group(1))

    def test_the_lock_age_check_hands_args_to_the_checker_and_nothing_without_them(self):
        # A second lock file (testing-desktop's mobile/) is a second call with `args: --lock mobile/Cargo.lock`.
        pwsh = shutil.which("pwsh")
        if pwsh is None:
            self.skipTest("n/a  no pwsh on this machine")
        text = (KIT / "lock-age" / "action.yml").read_text(encoding="utf-8")
        body = re.search(r"^    - id: check\n(?:      .*\n)*?      run: \|\n((?:        .*\n)+)", text, re.M)
        self.assertIsNotNone(body, "no run script of the check")
        script = "".join(line[8:] + "\n" for line in body.group(1).splitlines())
        self.assertIn("ARGS: ${{ inputs.args }}", text)
        with tempfile.TemporaryDirectory() as folder:
            checker = Path(folder, "checker.py")
            seen = Path(folder, "argv.json")
            checker.write_text(
                "import json, sys\n" f"open({str(seen)!r}, 'w').write(json.dumps(sys.argv[1:]))\n", encoding="utf-8"
            )
            run = Path(folder, "check.ps1")
            run.write_text(script, encoding="utf-8")
            for args, want in [
                ("--lock mobile/Cargo.lock", ["--min-days", "7", "--lock", "mobile/Cargo.lock"]),
                ("", ["--min-days", "7"]),
                ("  --lock  x.lock ", ["--min-days", "7", "--lock", "x.lock"]),
            ]:
                with self.subTest(args=args):
                    env = {**os.environ, "SCRIPT": str(checker), "MIN_DAYS": "7", "ARGS": args}
                    done = subprocess.run([pwsh, "-NoProfile", "-File", str(run)], env=env, capture_output=True, text=True)
                    self.assertEqual(done.returncode, 0, done.stderr)
                    self.assertEqual(json.loads(seen.read_text(encoding="utf-8")), want)

    def test_the_plan_action_exposes_what_the_guard_and_the_docs_name(self):
        text = (KIT / "plan" / "action.yml").read_text(encoding="utf-8")
        self.assertIn("results:", text)
        self.assertIn("parts:", text)
        self.assertIn("steps.finish.outputs.results", text)
        self.assertIn("continue-on-error: true", text)
        self.assertIn("toJSON(steps.reuse.outputs)", text)


class NvimLock(unittest.TestCase):
    def archive(self) -> bytes:
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as zipped:
            zipped.writestr("nvim-win64/bin/nvim.exe", b"MZ")
        return buffer.getvalue()

    def run_lock(self, data: bytes, sha: str, url: str = nvim_lock.ALLOWED + "v0.0.0/nvim-win64.zip") -> tuple[int, str]:
        with tempfile.TemporaryDirectory() as tmp:
            lock = Path(tmp, "nvim.lock")
            lock.write_text(f"# c\nversion = v0.0.0\nurl     = {url}\nsha256  = {sha}\n", encoding="utf-8")
            path_file = Path(tmp, "path.txt")
            env = {"GITHUB_PATH": str(path_file), "RUNNER_TEMP": tmp}
            response = io.BytesIO(data)
            response.__enter__ = lambda self=response: self  # type: ignore[method-assign]
            with (
                unittest.mock.patch.dict(os.environ, env),
                unittest.mock.patch.object(nvim_lock.os, "name", "nt"),
                unittest.mock.patch("urllib.request.urlopen", return_value=unittest.mock.MagicMock(__enter__=lambda s: response, __exit__=lambda *a: False)),
                unittest.mock.patch("sys.stderr", io.StringIO()),
                unittest.mock.patch("sys.stdout", io.StringIO()),
            ):
                code = nvim_lock.main(["--lock", str(lock)])
            return code, path_file.read_text(encoding="utf-8") if path_file.exists() else ""

    def test_a_matching_checksum_puts_nvim_on_the_path(self):
        data = self.archive()
        code, path = self.run_lock(data, hashlib.sha256(data).hexdigest())
        self.assertEqual(code, 0)
        self.assertIn("nvim-win64", path)

    def test_a_different_checksum_uses_nothing_of_the_archive(self):
        code, path = self.run_lock(self.archive(), "0" * 64)
        self.assertEqual((code, path), (1, ""))

    def test_a_url_outside_neovims_releases_is_refused(self):
        data = self.archive()
        code, path = self.run_lock(data, hashlib.sha256(data).hexdigest(), url="https://example.com/nvim.zip")
        self.assertEqual((code, path), (1, ""))


if __name__ == "__main__":
    unittest.main()
