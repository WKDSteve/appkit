#!/usr/bin/env python3
"""Fail when the `resolution:` of an appkit package in a pnpm-lock.yaml lost its `path: <folder>`.

An app takes `appkit-ui` (folder `ui-kit`) and `appkit-web` (folder `web-kit`) from this repository by a git
specifier (`github:WKDSteve/appkit#<tag>&path:ui-kit`). A `pnpm add` or `pnpm update` can rewrite the line
`resolution:` of such a package in the `packages:` section without `path: <folder>`: the machine that ran it keeps
working, a fresh `pnpm install --frozen-lockfile` extracts the whole repository and finds no package files
(`Cannot find package 'appkit-ui/pair'`). Every entry of every kit package must carry the path, and there must be one.

The packages are read from the lock, not listed here: a package counts when the lock takes it from WKDSteve/appkit,
either as a dependency with such a specifier or as an entry of `packages:` whose key names that repository. So an app
that takes only `appkit-ui` is checked for that alone, and a package the kit gains later needs no change here.

`gitHosted: true` and `integrity` are not demanded: pnpm 10.29.2 writes `{path, tarball}` for these tarballs and
installs it into a fresh store, while an `integrity` it wrote earlier fails to extract the new tarball.

    python check_pnpm_resolution.py [--lock pnpm-lock.yaml] [--require appkit-ui,appkit-web]

Exit 0: every kit package has a resolution with its folder. Exit 1: what is wrong is listed (also: the lock names no
kit package, or one of `--require` is missing). Exit 2: the lock cannot be read.

Only the pnpm lock is read here; the pin of Cargo.lock to the tag stays with the app.
"""

from __future__ import annotations

import argparse
import re
import sys

REPO = r"WKDSteve/appkit"
# `github:WKDSteve/appkit#v0.3.0&path:ui-kit`, also as a git+https URL (pnpm writes the first form in both cases).
SPECIFIER = re.compile(
    rf"^\s+(?P<name>[^\s:]+):\n\s+specifier: (?:github:{REPO}|git\+https://github\.com/{REPO}(?:\.git)?)"
    r"#[^&\s]+&path:(?P<folder>[^\s]+)\s*$",
    re.M,
)
# The key of an entry of `packages:` (or `snapshots:`): the tarball of a commit, or the git URL, then `&path:`/`#path:`.
SOURCE = (
    rf"(?:https://codeload\.github\.com/{REPO}/tar\.gz/[0-9a-f]{{40}}(?P<tpath>#path:[^\s(:]+)?"
    rf"|git\+https://github\.com/{REPO}(?:\.git)?#[0-9a-f]{{40}}(?P<gpath>&path:[^\s(:]+)?)"
)
ENTRY = re.compile(
    rf"^  (?P<name>[^\s@:]+)@{SOURCE}(?:\([^)]*\))?:(?P<inline> .*)?\n(?P<next> +resolution: .*)?",
    re.M,
)


def read_packages(lock_text: str) -> dict[str, set[str]]:
    """Package name -> the folders the lock takes it from: what the importers specify, what the keys name."""
    found: dict[str, set[str]] = {}
    for match in SPECIFIER.finditer(lock_text):
        found.setdefault(match["name"], set()).add(match["folder"])
    for match in ENTRY.finditer(lock_text):
        path = match["tpath"] or match["gpath"]
        found.setdefault(match["name"], set())
        if path:
            found[match["name"]].add(path.split("path:", 1)[1])
    return found


def problems(lock_text: str, require: tuple[str, ...] = ()) -> list[str]:
    """What is wrong with the resolutions of the kit packages of the lock."""
    packages = read_packages(lock_text)
    out: list[str] = []
    if not packages:
        out.append("pnpm-lock.yaml takes no package from WKDSteve/appkit (nothing to check)")
    for name in require:
        if name not in packages:
            out.append(f"{name}: required, but pnpm-lock.yaml does not take it from WKDSteve/appkit")
    for name, folders in sorted(packages.items()):
        entries = [m for m in ENTRY.finditer(lock_text) if m["name"] == name and m["next"]]
        if not folders:
            out.append(f"{name}: pnpm-lock.yaml takes it from WKDSteve/appkit without a `path:` (the whole repository)")
            continue
        if len(folders) > 1:
            out.append(f"{name}: pnpm-lock.yaml takes it from several folders: {sorted(folders)}")
            continue
        folder = next(iter(folders))
        if not entries:
            out.append(f"{name}: pnpm-lock.yaml has no package entry with a resolution for the folder {folder}")
            continue
        for match in entries:
            if not (match["tpath"] or match["gpath"]):
                out.append(f"{name}: the key of its entry in pnpm-lock.yaml lost `path:{folder}` (a pnpm add rewrote it)")
            if not re.search(rf"\bpath: {re.escape(folder)}\b", match["next"]):
                out.append(f"{name}: the resolution in pnpm-lock.yaml lost `path: {folder}` (a pnpm add rewrote it)")
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--lock", default="pnpm-lock.yaml", help="the pnpm lock of the page (ui/pnpm-lock.yaml in the apps)")
    parser.add_argument("--require", default="", help="package names that must be in the lock, separated by commas")
    args = parser.parse_args(argv)
    try:
        with open(args.lock, encoding="utf-8") as f:
            text = f.read()
    except OSError as err:
        print(f"cannot read {args.lock}: {err}", file=sys.stderr)
        return 2
    found = problems(text, tuple(n for n in args.require.split(",") if n))
    for line in found:
        print(line)
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
