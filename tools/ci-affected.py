#!/usr/bin/env python3
"""Run a command of `.testing.lua` only when the diff reaches the paths it checks.

    python tools/ci-affected.py --paths crates,Cargo.toml,Cargo.lock -- cargo clippy --workspace --locked

`testing ci commit` checks a commit in a worktree of its own and has no per-step selection for a repository without a
Lua suite, so the expensive steps (clippy, the Rust tests, the page tests) would run for a commit that only touches
`tools/`. This wrapper makes the choice: it compares the commit with its base and runs the command (its exit code is
the step's) when a changed file is one of `--paths` (a file, or a folder: everything below it), else it says so and
ends with 0 without running it. A step that skips like this is green, not "partial": nothing was left unchecked, the
change cannot reach what the step checks.

The base is `--base REF` (default `origin/main`): the merge base of HEAD and REF. A commit that is on REF already (the
merge base is HEAD itself) is compared with its parent. Where git cannot say (no such ref, no parent: a first commit,
a shallow clone) every path counts as changed and the command runs: it never skips on a guess.
"""

from __future__ import annotations

import argparse
import subprocess
import sys


def git(*args: str) -> str | None:
    res = subprocess.run(["git", *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    return res.stdout.strip() if res.returncode == 0 else None


def changed_files(base: str) -> list[str] | None:
    """The files HEAD changed against its base (see the head of the file); None when git cannot say."""
    head = git("rev-parse", "HEAD")
    fork = git("merge-base", "HEAD", base)
    if head is None or fork is None:
        return None
    if fork == head:
        fork = git("rev-parse", "HEAD^")
        if fork is None:
            return None
    names = git("diff", "--name-only", "-z", fork, "HEAD")
    if names is None:
        return None
    return [n for n in names.split("\0") if n]


def reaches(files: list[str], paths: list[str]) -> str | None:
    """The first changed file that is one of `paths` or below one of them, else None."""
    for name in files:
        for path in paths:
            folder = path.rstrip("/")
            if name == folder or name.startswith(folder + "/"):
                return name
    return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run a command only when the diff reaches the given paths.")
    parser.add_argument("--paths", required=True, help="comma separated files and folders (relative to the root)")
    parser.add_argument("--base", default="origin/main", help="the ref the commit is compared with (default origin/main)")
    parser.add_argument("command", nargs=argparse.REMAINDER, help="-- and the command")
    args = parser.parse_args(argv)
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    paths = [p.strip() for p in args.paths.split(",") if p.strip()]
    if not command or not paths:
        print("error: --paths and a command after -- are needed", file=sys.stderr)
        return 2
    files = changed_files(args.base)
    if files is None:
        print(f"ci-affected: cannot compare with {args.base}: every path counts as changed")
    else:
        hit = reaches(files, paths)
        if hit is None:
            print(f"ci-affected: nothing under {', '.join(paths)} changed: not run ({' '.join(command[:3])} ...)")
            return 0
        print(f"ci-affected: {hit} changed: run")
    try:
        return subprocess.run(command).returncode
    except OSError as err:
        print(f"ci-affected: cannot start {command[0]}: {err}", file=sys.stderr)
        return 127


if __name__ == "__main__":
    # Redirected on Windows, stdout has the code page: a character outside it (a file name)
    # is printed escaped then, as stderr does, instead of ending the run.
    sys.stdout.reconfigure(errors="backslashreplace")
    sys.exit(main())
