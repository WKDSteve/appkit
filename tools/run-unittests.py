#!/usr/bin/env python3
"""Run a unittest suite in several processes side by side, and fail unless every test it found ran and passed.

    python tools/run-unittests.py [--jobs N] [--chunk K] [--pattern P] START_DIR

The suites of the release kit and of tools/ start real programs in nearly every test (pwsh, bash, git, the scripts
of the kit); one after another they took 387 to 650 s and 104 to 342 s on the self-hosted runner (runs 49238586520,
48512886997), most of it waiting for those programs. The tests are independent (each its own temp dir, servers on
port 0, no setUpClass), so this finds them as `python -m unittest discover` does, cuts them into chunks of K tests
of the same class, and runs each chunk as `python -m unittest <id>...` in its own process, N at a time.

A chunk that fails is printed whole (its output as unittest wrote it); the rest says one line each. The run fails
(exit 1) when a chunk fails, or when the number of tests the chunks ran differs from the number found (a chunk that
ran nothing passes on its own, so the count is checked). Exit 2: wrong arguments, or no test found.
"""

import argparse
import os
import re
import subprocess
import sys
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


def test_ids(suite):
    """The ids of the tests of a suite, in the order discovery gives them."""
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from test_ids(item)
        else:
            yield item.id()


def chunks(ids, size):
    """Consecutive ids of the same class, at most `size` in a chunk."""
    out, current, current_class = [], [], None
    for test_id in ids:
        klass = test_id.rsplit(".", 1)[0]
        if current and (klass != current_class or len(current) >= size):
            out.append(current)
            current = []
        current.append(test_id)
        current_class = klass
    if current:
        out.append(current)
    return out


RAN = re.compile(r"^Ran (\d+) tests? in ", re.M)


def ran(output):
    """How many tests a unittest run says it ran (0 when it says nothing): its last such line, because a test can
    print one of its own before it (the summary of unittest comes at the end)."""
    found = RAN.findall(output)
    return int(found[-1]) if found else 0


def run_chunk(start_dir, ids):
    """One chunk in a process of its own, in the working directory of this one (as `discover -s` keeps it), with
    START_DIR on the import path (as discovery puts it there)."""
    started = time.monotonic()
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(p for p in (str(start_dir), env.get("PYTHONPATH", "")) if p)
    # The output is read as UTF-8, so the chunk writes it so; on Windows a pipe would otherwise get the code page,
    # and a test that prints a character outside it fails here although it passes in a UTF-8 console.
    env["PYTHONIOENCODING"] = "utf-8"
    done = subprocess.run(
        [sys.executable, "-m", "unittest", "-v", *ids],
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    return done.returncode, done.stdout, time.monotonic() - started


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("start_dir")
    parser.add_argument("--pattern", default="test*.py")
    parser.add_argument("--jobs", type=int, default=min(4, os.cpu_count() or 1))
    parser.add_argument("--chunk", type=int, default=4)
    args = parser.parse_args(argv)
    if args.jobs < 1 or args.chunk < 1:
        parser.error("--jobs and --chunk must be at least 1")

    start_dir = Path(args.start_dir).resolve()
    # Discovery imports the test modules from START_DIR, as `python -m unittest discover -s START_DIR` does.
    sys.path.insert(0, str(start_dir))
    suite = unittest.defaultTestLoader.discover(str(start_dir), pattern=args.pattern, top_level_dir=str(start_dir))
    ids = list(test_ids(suite))
    broken = [test_id for test_id in ids if test_id.startswith("unittest.loader._FailedTest")]
    if not ids:
        print(f"run-unittests: no test found in {start_dir} ({args.pattern})", file=sys.stderr)
        return 2
    if broken:
        print("run-unittests: modules that do not import:", *broken, sep="\n  ", file=sys.stderr)
        return 1

    parts = chunks(ids, args.chunk)
    started = time.monotonic()
    failed, total = [], 0
    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        for part, (code, output, seconds) in zip(parts, pool.map(lambda p: run_chunk(start_dir, p), parts)):
            count = ran(output)
            total += count
            name = part[0] if len(part) == 1 else f"{part[0]} (+{len(part) - 1})"
            print(f"{'ok  ' if code == 0 else 'FAIL'} {seconds:6.1f} s  {count:3d}  {name}", flush=True)
            if code != 0 or count != len(part):
                failed.append((part, output))
    print(f"run-unittests: {total} of {len(ids)} tests in {len(parts)} chunks, {args.jobs} at a time, "
          f"{time.monotonic() - started:.1f} s")
    for part, output in failed:
        print(f"\n===== {part[0]} ... ({len(part)} tests)\n{output}", file=sys.stderr)
    if failed:
        return 1
    if total != len(ids):
        print(f"run-unittests: {len(ids)} tests found, {total} ran", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
