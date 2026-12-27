#!/usr/bin/env python3
"""Wait until the build jobs of this run allow the rolling build to go up.

GitHub sometimes has no Mac for a job and gives it up only after up to an hour; a `publish` that `needs` the whole
matrix waits that long with Windows and Linux ready. This waits for the legs that are required, and for an optional
one (macOS) only while it can be expected to deliver:

  a required leg that is not green ................ stop
  the optional leg ran and is not green ........... stop
  the optional leg has a runner ................... wait for it
  the optional leg has no runner, GRACE after
  the last required leg was done (or given up) .... go without it

The jobs of the run are read with `gh api` (anybody may read them on a public repository, so no more rights are
needed). `optional=true|false` goes to $GITHUB_OUTPUT: whether the optional leg's file is part of this publish.
Exit 0: publish. Exit 1: publish nothing (the reason is printed).

    python wait_legs.py --repo owner/name --run 123 --required "build (windows)" --required "build (linux)" \\
        --optional "build (macos)"
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone

#: Errors of `gh` in a row before the run is red.
MAX_FAILURES = 5


def never_started(job: dict) -> bool:
    """Whether GitHub gave the job up before any runner took it: cancelled, no runner and not one step."""
    return job.get("conclusion") == "cancelled" and job.get("runner_id") in (0, None) and not job.get("steps")


def _time(text: str) -> datetime:
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def decide(jobs: list, required: list, optional: str, now: datetime, grace: timedelta) -> tuple:
    """("wait" | "go" | "stop", whether the optional leg is part of it, why)."""
    by_name: dict = {}
    for job in jobs:
        by_name.setdefault(job.get("name"), []).append(job)
    for name in [*required, optional]:
        if len(by_name.get(name, [])) > 1:
            return "stop", False, f"more than one job is called {name}"

    done_at = []
    waiting = []
    for name in required:
        job = by_name.get(name, [None])[0]
        if job is None or job.get("status") != "completed":
            waiting.append(name)
        elif job.get("conclusion") != "success":
            return "stop", False, f"{name} ended as {job.get('conclusion')}"
        elif job.get("completed_at"):
            done_at.append(_time(job["completed_at"]))

    job = by_name.get(optional, [None])[0]
    if job is not None and job.get("status") == "completed":
        if never_started(job):
            state = ("go", False, f"GitHub had no runner for {optional}")
        elif job.get("conclusion") != "success":
            return "stop", False, f"{optional} ran and ended as {job.get('conclusion')}"
        else:
            state = ("go", True, f"{optional} is green")
    elif job is None or job.get("status") == "in_progress" or job.get("runner_id") not in (0, None):
        # not listed yet counts as to come, a job with a runner is waited for to its end
        state = ("wait", False, f"{optional} is not done")
    elif not waiting and done_at and now - max(done_at) >= grace:
        state = ("go", False, f"{optional} has no runner {int(grace.total_seconds() // 60)} min after the others")
    else:
        state = ("wait", False, f"{optional} waits for a runner")

    if waiting:
        return "wait", False, "waiting for " + ", ".join(waiting)
    return state


def fetch_jobs(repo: str, run: str) -> list:
    out = subprocess.run(
        ["gh", "api", f"repos/{repo}/actions/runs/{run}/jobs?per_page=100"],
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    ).stdout
    return json.loads(out)["jobs"]


def wait(args, fetch=fetch_jobs, sleep=time.sleep, clock=lambda: datetime.now(timezone.utc)) -> tuple:
    """Poll until `decide` says go or stop. ("go"|"stop", optional part of it, why)."""
    end = clock() + timedelta(minutes=args.timeout)
    failures = 0
    said = None
    while True:
        try:
            jobs = fetch(args.repo, args.run)
            failures = 0
        except (subprocess.CalledProcessError, OSError, ValueError, KeyError) as error:
            failures += 1
            detail = (getattr(error, "stderr", "") or str(error)).strip()
            print(f"::warning::wait-legs: the jobs could not be read: {detail}", flush=True)
            if failures >= MAX_FAILURES:
                return "stop", False, f"the jobs could not be read {failures} times in a row"
        else:
            verdict, optional, why = decide(
                jobs, args.required, args.optional, clock(), timedelta(minutes=args.grace)
            )
            if verdict != "wait":
                return verdict, optional, why
            if why != said:
                print(f"wait-legs: {why}", flush=True)
                said = why
        if clock() >= end:
            return "stop", False, f"no decision after {args.timeout} min"
        sleep(args.interval)


def main(argv=None, **hooks) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--repo", required=True)
    parser.add_argument("--run", required=True)
    parser.add_argument("--required", action="append", required=True)
    parser.add_argument("--optional", required=True)
    parser.add_argument("--grace", type=float, default=10, help="minutes without a runner after the others")
    parser.add_argument("--timeout", type=float, default=180, help="minutes in all")
    parser.add_argument("--interval", type=float, default=30, help="seconds between two looks")
    args = parser.parse_args(argv)
    # one name a value, or a whole list of lines (the input of the action)
    args.required = [name.strip() for value in args.required for name in value.splitlines() if name.strip()]
    if not args.required:
        parser.error("--required names no job")
    verdict, optional, why = wait(args, **hooks)
    if verdict == "stop":
        print(f"::error::wait-legs: {why}")
        return 1
    print(f"::notice::wait-legs: {why}")
    output = os.environ.get("GITHUB_OUTPUT")
    if output:
        with open(output, "a", encoding="utf-8", newline="\n") as handle:
            handle.write(f"optional={'true' if optional else 'false'}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
