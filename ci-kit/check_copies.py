#!/usr/bin/env python3
"""Fail when an app's copy of a tool of appkit is not the file of the appkit it pins.

Some tools are copied into every app, so that they run there without appkit (before a commit, in the app's own
pipeline). Copies drift: `check-control-chars.py` had six texts in ten repositories, and most of them still passed over
a file with a NUL byte after the fix. This compares each copy an app has, byte for byte, with the file beside this
script, which is appkit at the commit the app pinned. Line ends do not count (a checkout on Windows may have CRLF).

A copy lies in `tools/` or `scripts/`. An app without the tool is not asked for it; one that has it needs its test too.

    python check_copies.py [--root .]

Exit 0: every copy is appkit's file. Exit 1: the copies that differ, and how to take the file. Exit 2: a file cannot be
read.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

KIT_TOOLS = Path(__file__).resolve().parent.parent / "tools"
FOLDERS = ("tools", "scripts")
# The tool, and what comes with it. A tool that every app takes word for word is added here.
COPIES = {"check-control-chars.py": ["test_check_control_chars.py"]}


def plain(data: bytes) -> bytes:
    return data.replace(b"\r\n", b"\n")


def check(root: Path, kit: Path = KIT_TOOLS) -> tuple[list[str], list[str]]:
    """The copies found (as paths below `root`), and what is wrong with them as sentences."""
    found, problems = [], []
    for tool, rest in COPIES.items():
        for folder in FOLDERS:
            if not (root / folder / tool).is_file():
                continue
            for name in [tool, *rest]:
                ours = f"{folder}/{name}"
                found.append(ours)
                copy = root / folder / name
                if not copy.is_file():
                    problems.append(f"{ours} is missing beside {folder}/{tool}: take appkit's tools/{name}")
                elif plain(copy.read_bytes()) != plain((kit / name).read_bytes()):
                    problems.append(f"{ours} is not appkit's tools/{name}")
    return found, problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--root", type=Path, default=Path("."))
    args = parser.parse_args(argv)
    try:
        found, problems = check(args.root)
    except OSError as e:
        print(f"check_copies: not checked: {e}", file=sys.stderr)
        return 2
    for problem in problems:
        print(f"check_copies: {problem}", file=sys.stderr)
    if problems:
        print("check_copies: take the file at the commit the app pins, `git -C <appkit> show <sha>:tools/<name>`; a change "
              "of the tool goes into appkit first", file=sys.stderr)
        return 1
    print(f"check_copies: {', '.join(found)}: as in appkit" if found else "check_copies: no copy of a tool here")
    return 0


if __name__ == "__main__":
    sys.exit(main())
