#!/usr/bin/env python3
"""Write the `version.json` that goes on every build of the release kit.

A hub that lists apps (hub-desktop) shows "update available" by comparing the version of the installed
app with the newest build. It reads this one small file, from the same place for every app
(`releases/download/<channel>/version.json`), instead of the release API of each app.

    version_json.py OUT --app NAME --channel latest|nightly|stable|vX.Y.Z [--version V] [--commit SHA] [--date ISO]

The document (schema `release-kit-version/1`, a later minor version only adds keys):

    {"schema": "release-kit-version/1", "app": "demo", "channel": "latest", "version": "1.2.3",
     "commit": "<40 hex>", "date": "2026-11-01T12:00:00Z"}

`version` is the version the program reports about itself (`null` when a rolling build is not told it),
`commit` is the commit of the files (`null` for a release, whose tag the kit does not resolve), `date` is
when the build was published (UTC). A release carries the version of its tag; a different `--version` is
refused, so the file can never say something else than the tag.

A rolling build whose run did not build every file adds `kept` (`{"<file>": "<commit>"}`: an earlier file that
stayed, and the commit it is from, not `commit`) and `missing` (`["<file>"]`: not on the channel at all). A reader
that offers updates for a file in `kept` compares with that commit.

    version_json.py OUT --app ... [--kept FILE=SHA]... [--missing FILE]...
    version_json.py --commit-of FILE DOC     the commit FILE is from, by an earlier document
    version_json.py --page DOC               the lines of the release page about `kept` and `missing`
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

SCHEMA = "release-kit-version/1"

WORD = re.compile(r"^[A-Za-z0-9._-]+$")
CHANNEL = re.compile(r"^(latest|nightly|stable|v([0-9]+\.[0-9]+\.[0-9]+[A-Za-z0-9.-]*))$")
VERSION = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+[A-Za-z0-9.+-]*$")
COMMIT = re.compile(r"^[0-9a-f]{40}$")
DATE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$")


class VersionError(Exception):
    pass


def commit_of(doc: object, name: str) -> str:
    """The commit the file `name` of an earlier document is from; empty when the document does not say it."""
    if not isinstance(doc, dict) or doc.get("schema") != SCHEMA:
        return ""
    missing = doc.get("missing")
    if isinstance(missing, list) and name in missing:
        return ""
    kept = doc.get("kept")
    commit = kept[name] if isinstance(kept, dict) and name in kept else doc.get("commit")
    return commit if isinstance(commit, str) and COMMIT.fullmatch(commit) else ""


def page(doc: dict[str, object]) -> str:
    """What the release page says about the files that are not of this build."""
    kept = doc.get("kept") or {}
    missing = doc.get("missing") or []
    assert isinstance(kept, dict) and isinstance(missing, list)
    lines = [f"`{name}` was not built this time: it is still the one of commit `{sha}`." for name, sha in kept.items()]
    lines += [f"`{name}` is not part of this build." for name in missing]
    return "".join(f"{line}\n" for line in lines)


def make(
    app: str,
    channel: str,
    version: str = "",
    commit: str = "",
    date: str = "",
    kept: dict[str, str] | None = None,
    missing: list[str] | None = None,
) -> dict[str, object]:
    """The document for one build; every value is checked, none is trusted."""
    if not WORD.fullmatch(app):
        raise VersionError("--app must be a plain word")
    tag = CHANNEL.fullmatch(channel)
    if not tag:
        raise VersionError("--channel must be latest, nightly, stable or vX.Y.Z")
    if version and not VERSION.fullmatch(version):
        raise VersionError(f"--version must be X.Y.Z, got {version!r}")
    if tag.group(2):
        if version and version != tag.group(2):
            raise VersionError(f"--version {version} is not the version of the tag {channel}")
        version = tag.group(2)
    if commit and not COMMIT.fullmatch(commit):
        raise VersionError("--commit must be a full commit id")
    date = date or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    if not DATE.fullmatch(date):
        raise VersionError("--date must be YYYY-MM-DDTHH:MM:SSZ")
    for name, sha in (kept or {}).items():
        if not WORD.fullmatch(name) or not COMMIT.fullmatch(sha):
            raise VersionError("--kept must be FILE=<full commit id>")
    if not all(WORD.fullmatch(name) for name in missing or []):
        raise VersionError("--missing must be a plain file name")
    doc: dict[str, object] = {
        "schema": SCHEMA,
        "app": app,
        "channel": channel,
        "version": version or None,
        "commit": commit or None,
        "date": date,
    }
    if kept:
        doc["kept"] = dict(sorted(kept.items()))
    if missing:
        doc["missing"] = sorted(missing)
    return doc


def read(path: str) -> object:
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def main(argv: list[str]) -> int:
    if len(argv) == 3 and argv[0] == "--commit-of":
        sys.stdout.write(commit_of(read(argv[2]), argv[1]))
        return 0
    if len(argv) == 2 and argv[0] == "--page":
        doc = read(argv[1])
        if not isinstance(doc, dict):
            print(f"version_json.py: {argv[1]} is no document", file=sys.stderr)
            return 1
        sys.stdout.write(page(doc))
        return 0
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("out", type=Path)
    parser.add_argument("--app", required=True)
    parser.add_argument("--channel", required=True)
    parser.add_argument("--version", default="")
    parser.add_argument("--commit", default="")
    parser.add_argument("--date", default="")
    parser.add_argument("--kept", action="append", default=[])
    parser.add_argument("--missing", action="append", default=[])
    args = parser.parse_args(argv)
    try:
        kept = dict(pair.partition("=")[::2] for pair in args.kept)
        doc = make(args.app, args.channel, args.version, args.commit, args.date, kept, args.missing)
    except VersionError as err:
        print(f"version_json.py: {err}", file=sys.stderr)
        return 1
    args.out.write_bytes((json.dumps(doc, indent=2) + "\n").encode("utf-8"))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
