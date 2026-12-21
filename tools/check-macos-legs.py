#!/usr/bin/env python3
"""The verdict on the hosted macOS legs of the CI, which run with `continue-on-error`.

GitHub's hosted Macs are sometimes out of capacity: after about 15 minutes the job ends `cancelled` with no runner and
no step ("The job was not acquired by Runner of type hosted"), whatever its `timeout-minutes`. No test ran, so it says
nothing about the code and must not turn the run red. A leg that did get a runner counts like any other job.

    gh api --paginate .../runs/<id>/attempts/<n>/jobs --jq '.jobs[]' | python check-macos-legs.py <job name>...

Reads one JSON job per line from stdin. Exit 0 when every named job succeeded or never got a runner (a warning is
printed), 1 when one of them really failed or is missing from the list, 2 on wrong use.
"""

import json
import sys


def never_started(job):
    """Cancelled before any runner took it: no runner and no step."""
    return job.get("conclusion") == "cancelled" and not job.get("runner_name") and not job.get("steps")


def judge(jobs, names):
    """(findings that fail the run, warnings) for the jobs named `names`."""
    failed, warnings = [], []
    for name in names:
        found = [job for job in jobs if job.get("name") == name]
        if not found:
            failed.append(f"{name}: not in the jobs of this run")
        for job in found:
            if job.get("conclusion") == "success":
                continue
            if never_started(job):
                warnings.append(f"{name}: no hosted runner took it, no test ran")
            else:
                failed.append(f"{name}: {job.get('conclusion') or 'not finished'}")
    return failed, warnings


def main(argv, lines):
    if not argv:
        print("usage: check-macos-legs.py <job name>...", file=sys.stderr)
        return 2
    jobs = [json.loads(line) for line in lines if line.strip()]
    failed, warnings = judge(jobs, argv)
    for text in warnings:
        print(f"::warning::{text}")
    for text in failed:
        print(f"::error::{text}")
    if not failed and not warnings:
        print("every macOS leg succeeded")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:], sys.stdin))
