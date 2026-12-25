#!/usr/bin/env python3
"""Fail when the CI workflow of an app leaves the shape of the CI kit.

A workflow cannot be run locally, so what went wrong before is checked as text, against the app's plan file
(`.github/ci-plan.txt`, see ci_plan.py):

  * every `uses:` names a commit (40 hex digits), never a tag or a branch; every action of this kit is pinned to
    the same commit (one version of the kit per app);
  * a job `plan` uses `ci-kit/plan`; every other job says `needs: plan` and has an `if:` that reads
    `needs.plan.outputs`, so no job can run without the plan's answer;
  * every job named in the plan file exists in the workflow;
  * the workflow has `permissions:` and `concurrency:`, every job a `timeout-minutes:`;
  * no `fromJSON(fromJSON(...))`: a member of `parts` is a list already, and a matrix that fails to evaluate drops its
    job from the run without a message;
  * no `always()` (it also runs after a cancel: `!cancelled()`), no `tar -t... | grep -q` (GNU tar dies of SIGPIPE
    under `pipefail` when a line follows the match);
  * a workflow with a self-hosted job has no `pull_request` or `pull_request_target` trigger (a pull request would
    run its own workflow code on the maintainer's machine);
  * `visibility: private` in the plan file: no GitHub-hosted runner is named (a private repository has none here;
    the kit says it and changes nothing).

Warnings (the exit code stays 0): a self-hosted job with more than three JavaScript actions (each opens a window
through the runner's Node until the runner service plan has solved that).

    python check_ci.py [--workflow .github/workflows/ci.yml] [--plan-file .github/ci-plan.txt]

Exit 0: the shape holds. Exit 1: the findings are listed. Exit 2: a file cannot be read.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ci_plan  # noqa: E402

KIT_USE = re.compile(r"uses:\s*WKDSteve/appkit/ci-kit/[A-Za-z0-9_-]+@([0-9a-f]{40})\b")
USES = re.compile(r"^\s*(?:-\s+)?uses:\s*(\S+)", re.M)
HOSTED = re.compile(r"\b(?:ubuntu|windows|macos)-(?:latest|[0-9][0-9.]*)\b")
TAR_GREP = re.compile(r"\btar\s+-?[a-zA-Z]*t[a-zA-Z]*\b[^\n|]*\|\s*grep\s+-[a-zA-Z]*q")
JS_ACTION_LIMIT = 3


def unpinned(ref: str) -> bool:
    """Whether the guard refuses this `uses:`."""
    if ref.startswith("./") or ref.startswith("${{"):
        return False
    return not re.search(r"@[0-9a-f]{40}$", ref)


def jobs_of(text: str) -> dict[str, str]:
    """Job key -> its lines, for the jobs under the top-level `jobs:`."""
    top = re.search(r"^jobs:\s*\n(.*)\Z", text, re.M | re.S)
    if not top:
        return {}
    body = top.group(1)
    found: dict[str, str] = {}
    for match in re.finditer(r"^  ([A-Za-z0-9_-]+):\s*\n(.*?)(?=^  [A-Za-z0-9_-]+:\s*\n|\Z)", body, re.M | re.S):
        found[match[1]] = match[2]
    return found


def triggers(text: str) -> str:
    match = re.search(r"^on:\s*\n(.*?)(?=^[A-Za-z_-]+:|\Z)", text, re.M | re.S)
    return match.group(1) if match else ""


def needs_plan(job: str) -> bool:
    if re.search(r"^    needs:\s*plan\s*$", job, re.M):
        return True
    inline = re.search(r"^    needs:\s*\[([^\]]*)\]", job, re.M)
    if inline and "plan" in [item.strip() for item in inline.group(1).split(",")]:
        return True
    block = re.search(r"^    needs:\s*\n((?:\s+-\s+\S+\s*\n)+)", job, re.M)
    return bool(block and re.search(r"-\s+plan\s*$", block.group(1), re.M))


def check(workflow: str, plan: ci_plan.Plan) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    # A comment may talk about a self-hosted runner or `always()`; only the lines of the workflow count.
    workflow = "\n".join(line for line in workflow.splitlines() if not line.lstrip().startswith("#"))
    jobs = jobs_of(workflow)
    if not jobs:
        return ["the workflow has no jobs"], warnings

    for ref in USES.findall(workflow):
        if unpinned(ref):
            errors.append(f"`uses: {ref}` is not pinned to a commit (40 hex digits)")
    kit_commits = set(KIT_USE.findall(workflow))
    if len(kit_commits) > 1:
        errors.append("the ci-kit actions are pinned to more than one commit: " + ", ".join(sorted(c[:12] for c in kit_commits)))

    if "plan" not in jobs:
        errors.append("there is no job `plan`")
    elif "WKDSteve/appkit/ci-kit/plan@" not in jobs["plan"]:
        errors.append("the job `plan` does not use WKDSteve/appkit/ci-kit/plan")
    for key, body in jobs.items():
        if key == "plan":
            continue
        if not needs_plan(body):
            errors.append(f"the job `{key}` does not say `needs: plan`")
        if not re.search(r"^    if:.*needs\.plan\.outputs", body, re.M):
            errors.append(f"the job `{key}` has no `if:` that reads needs.plan.outputs")
    for job in plan.jobs:
        if job.key not in jobs:
            errors.append(f"the plan file names the job `{job.key}`, the workflow has none")

    if not re.search(r"^permissions:", workflow, re.M):
        errors.append("the workflow has no top-level `permissions:`")
    if not re.search(r"^concurrency:", workflow, re.M):
        errors.append("the workflow has no top-level `concurrency:`")
    for key, body in jobs.items():
        if not re.search(r"^    timeout-minutes:", body, re.M):
            errors.append(f"the job `{key}` has no `timeout-minutes:`")

    if re.search(r"\balways\(\)", workflow):
        errors.append("`always()` runs after a cancel too; use `!cancelled()`")
    if TAR_GREP.search(workflow):
        errors.append("an archive listing piped into `grep -q` dies of SIGPIPE under pipefail; list it to a file or a variable")
    if re.search(r"fromJSON\(\s*fromJSON\(", workflow):
        errors.append(
            "`fromJSON(fromJSON(...))`: a member of `parts` is a list already; a second fromJSON fails and GitHub leaves "
            "the job out of the run without a message (take `fromJSON(needs.plan.outputs.parts).<job>`)"
        )

    self_hosted = {key: body for key, body in jobs.items() if "self-hosted" in body}
    if self_hosted and re.search(r"^\s+pull_request(?:_target)?:", triggers(workflow), re.M):
        errors.append(
            "a job runs on a self-hosted runner and the workflow has a `pull_request` trigger: "
            "a pull request would run its own workflow code on that machine"
        )
    for key, body in self_hosted.items():
        count = len([ref for ref in USES.findall(body) if not ref.startswith("./")])
        if count > JS_ACTION_LIMIT:
            warnings.append(f"the self-hosted job `{key}` uses {count} actions (each JavaScript action opens a window on the runner)")
    if plan.visibility == "private":
        for match in sorted(set(HOSTED.findall(workflow))):
            errors.append(f"visibility is private, and the workflow names the hosted runner `{match}`")
    return errors, warnings


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--workflow", default=".github/workflows/ci.yml")
    parser.add_argument("--plan-file", default=".github/ci-plan.txt")
    args = parser.parse_args(argv)
    try:
        workflow = Path(args.workflow).read_text(encoding="utf-8")
        plan = ci_plan.parse(Path(args.plan_file).read_text(encoding="utf-8"))
    except OSError as error:
        print(f"check_ci: {error}", file=sys.stderr)
        return 2
    except ci_plan.PlanError as error:
        print(f"check_ci: {args.plan_file}: {error}")
        return 1
    errors, warnings = check(workflow, plan)
    for line in warnings:
        print(f"warning: {line}")
    for line in errors:
        print(f"{args.workflow}: {line}")
    if not errors:
        print(f"{args.workflow}: the shape of the ci-kit holds ({len(plan.jobs)} jobs in the plan file)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
