#!/usr/bin/env python3
"""The plan of an app's CI: which jobs a run needs, decided by `testing ci reuse` of testing.nvim.

The app names, once, the paths every job reads (`.github/ci-plan.txt`, format below). `run` hands them to
`testing ci reuse`, which marks a job `reuse` when an earlier run of the same workflow on an ancestor had it green
and none of its paths changed since. `finish` turns the outputs of that step into the two outputs of the
action: `results` (job -> "reuse" or "run") and `parts` (split job -> the parts that run).

    ci_plan.py run --plan-file FILE --testing DIR     # runs `nvim ... testing.lua ci reuse`
    ci_plan.py finish --plan-file FILE                # reads REUSE_OUTPUTS (JSON), writes GITHUB_OUTPUT

The plan file, one entry per line, `#` starts a comment:

    visibility: public                  # public (default) or private; check_ci.py reads it
    @common = tools,.github,Cargo.toml  # a group of paths; a path `@name` inside a list takes the group in
    ui = @common,ui                     # a job: the git pathspecs it reads
    browser x4 = @common,ui,crates      # a job in 4 parts: browser1 .. browser4, shown as "browser (1/4)"
    hygiene =                           # no paths: runs for every new tree

Exit 0 on success. Exit 2: the plan file is wrong or `run` could not start. The `reuse` step itself is meant to be
`continue-on-error`: the worst case of a failed plan is a full run, never a green run that skipped something.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

# A console program started from a runner step with no console of its own opens a window on Windows.
HIDDEN: dict[str, int] = {"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32" else {}

NAME = r"[A-Za-z0-9_-]+"
JOB_LINE = re.compile(rf"^({NAME})(?:\s+x([1-9][0-9]*))?\s*=(.*)$")
GROUP_LINE = re.compile(rf"^@({NAME})\s*=(.*)$")
DIRECTIVE = re.compile(rf"^({NAME})\s*:\s*(\S+)$")


class PlanError(Exception):
    """The plan file is wrong."""


@dataclass
class Job:
    key: str
    parts: int  # 0: not split
    paths: list[str]

    def names(self) -> list[tuple[str, str]]:
        """(key given to `testing ci reuse`, name shown) for every part, or the job itself."""
        if not self.parts:
            return [(self.key, self.key)]
        return [(f"{self.key}{i}", f"{self.key} ({i}/{self.parts})") for i in range(1, self.parts + 1)]


@dataclass
class Plan:
    visibility: str = "public"
    jobs: list[Job] = field(default_factory=list)


def split_paths(value: str) -> list[str]:
    return [item.strip() for item in value.split(",") if item.strip()]


def parse(text: str) -> Plan:
    groups: dict[str, list[str]] = {}
    raw_jobs: list[tuple[str, int, list[str]]] = []
    plan = Plan()
    for number, line in enumerate(text.splitlines(), 1):
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        if match := GROUP_LINE.match(line):
            if match[1] in groups:
                raise PlanError(f"line {number}: group @{match[1]} is defined twice")
            groups[match[1]] = split_paths(match[2])
        elif match := JOB_LINE.match(line):
            if any(match[1] == key for key, _, _ in raw_jobs):
                raise PlanError(f"line {number}: job {match[1]} is listed twice")
            raw_jobs.append((match[1], int(match[2] or 0), split_paths(match[3])))
        elif match := DIRECTIVE.match(line):
            if match[1] != "visibility":
                raise PlanError(f"line {number}: unknown setting {match[1]!r}")
            if match[2] not in ("public", "private"):
                raise PlanError(f"line {number}: visibility is public or private, not {match[2]!r}")
            plan.visibility = match[2]
        else:
            raise PlanError(f"line {number}: not a group, a job or a setting: {line!r}")

    def expand(paths: list[str], seen: tuple[str, ...]) -> list[str]:
        out: list[str] = []
        for path in paths:
            if not path.startswith("@"):
                out.append(path)
                continue
            name = path[1:]
            if name in seen:
                raise PlanError(f"group @{name} contains itself")
            if name not in groups:
                raise PlanError(f"group @{name} is not defined")
            out.extend(expand(groups[name], seen + (name,)))
        return list(dict.fromkeys(out))

    for key, parts, paths in raw_jobs:
        plan.jobs.append(Job(key, parts, expand(paths, ())))
    if not plan.jobs:
        raise PlanError("the plan names no job")
    if any(" " in path or "=" in path for job in plan.jobs for path in job.paths):
        raise PlanError("a path holds a space or an equals sign")
    # `browser1` of a split job `browser` must not be the key of another job.
    taken = [name for job in plan.jobs for name, _ in job.names()]
    if len(taken) != len(set(taken)):
        raise PlanError("two jobs end up with the same key (the parts of a split job are named <job>1, <job>2, ...)")
    return plan


def reuse_arguments(plan: Plan) -> list[str]:
    args: list[str] = []
    for job in plan.jobs:
        for key, shown in job.names():
            args.append(f"--job={key}={','.join(job.paths)}")
            if job.parts:
                args.append(f"--name={key}:{shown}")
    return args


def results(plan: Plan, outputs: dict[str, str]) -> tuple[dict[str, str], dict[str, list[int]]]:
    """job -> reuse|run (a split job is `reuse` only when every part is), and the parts that run."""
    out: dict[str, str] = {}
    parts: dict[str, list[int]] = {}
    for job in plan.jobs:
        if job.parts:
            running = [i for i in range(1, job.parts + 1) if outputs.get(f"{job.key}{i}") != "reuse"]
            parts[job.key] = running
            out[job.key] = "run" if running else "reuse"
        else:
            out[job.key] = "reuse" if outputs.get(job.key) == "reuse" else "run"
    return out, parts


def write_output(name: str, value: str) -> None:
    target = os.environ.get("GITHUB_OUTPUT")
    if target:
        with open(target, "a", encoding="utf-8") as handle:
            handle.write(f"{name}={value}\n")
    print(f"{name}={value}")


def command_run(args: argparse.Namespace) -> int:
    plan = parse(Path(args.plan_file).read_text(encoding="utf-8"))
    testing = Path(args.testing) / "scripts" / "testing.lua"
    if not testing.is_file():
        print(f"ci-kit plan: {testing} is not there", file=sys.stderr)
        return 2
    command = ["nvim", "-n", "-i", "NONE", "--headless", "-u", "NONE", "-l", str(testing), "ci", "reuse"]
    return subprocess.run(command + reuse_arguments(plan), check=False, **HIDDEN).returncode


def command_finish(args: argparse.Namespace) -> int:
    plan = parse(Path(args.plan_file).read_text(encoding="utf-8"))
    try:
        outputs = json.loads(os.environ.get("REUSE_OUTPUTS") or "{}")
    except json.JSONDecodeError:
        outputs = {}
    if not isinstance(outputs, dict):
        outputs = {}
    out, parts = results(plan, {str(k): str(v) for k, v in outputs.items()})
    write_output("results", json.dumps(out, separators=(",", ":")))
    write_output("parts", json.dumps(parts, separators=(",", ":")))
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        lines = [f"- {key}: {value}" for key, value in out.items()]
        lines += [f"- parts of {key} that run: {value}" for key, value in parts.items()]
        with open(summary, "a", encoding="utf-8") as handle:
            handle.write("\n".join(lines) + "\n")
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run")
    run.add_argument("--plan-file", required=True)
    run.add_argument("--testing", required=True)
    finish = sub.add_parser("finish")
    finish.add_argument("--plan-file", required=True)
    args = parser.parse_args(argv)
    try:
        return command_run(args) if args.command == "run" else command_finish(args)
    except (PlanError, OSError) as error:
        print(f"ci-kit plan: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
