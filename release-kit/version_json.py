#!/usr/bin/env python3
"""Write the `version.json` that goes on every build of the release kit.

A hub that lists apps (hub-desktop) shows "update available" by comparing the version of the installed
app with the newest build. It reads this one small file, from the same place for every app
(`releases/download/<channel>/version.json`), instead of the release API of each app.

    version_json.py OUT --app NAME --channel latest|nightly|stable|vX.Y.Z [--version V] [--commit SHA] [--date ISO]
                    [--file PATH]... [--kept PATH]... [--previous VERSION_JSON] [--previous-sums SHA256SUMS]
                    [--kept-out PATH] [--missing NAME]...

The document (schema `release-kit-version/1`, a later minor version only adds keys):

    {"schema": "release-kit-version/1", "app": "demo", "channel": "latest", "version": "1.2.3",
     "commit": "<40 hex>", "date": "2026-11-01T12:00:00Z"}

`version` is the version the program reports about itself (`null` when a rolling build is not told it),
`commit` is the commit of the files (`null` for a release, whose tag the kit does not resolve), `date` is
when the build was published (UTC). A release carries the version of its tag; a different `--version` is
refused, so the file can never say something else than the tag.

A rolling build also says which commit each built file is of (`files`: name to `commit` and `sha256`), since
a file may stay from the build before (`--kept`, see publish.sh): that one keeps the commit it was built from.
Its commit is only taken when the earlier `version.json` records exactly these bytes, or, for a build from
before `files`, when the earlier SHA256SUMS lists both these bytes and that very `version.json`. `--kept-out`
gets one line "<name> <commit> <sha256>" per kept file.
`missing` lists the files that were to be kept and that no build before had (`--missing`). A build with such a
file or a kept one is incomplete: pick_target.py builds its commit again.
"""

from __future__ import annotations

import argparse
import hashlib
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


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def kept_commit(name: str, sha256: str, previous: Path, sums: Path | None) -> str:
    """The commit the file `name` with these bytes was built from, by what the earlier build says of it."""
    doc = json.loads(previous.read_bytes().decode("utf-8"))
    files = doc.get("files")
    if files is not None:
        record = files.get(name) or {}
        commit = record.get("commit") if record.get("sha256") == sha256 else None
    else:
        listed = {}
        if sums is not None:
            for line in sums.read_text(encoding="utf-8").splitlines():
                hash_, _, entry = line.partition("  ")
                listed[entry] = hash_
        same_build = listed.get(name) == sha256 and listed.get("version.json") == digest(previous)
        commit = doc.get("commit") if same_build else None
    if not isinstance(commit, str) or not COMMIT.fullmatch(commit):
        raise VersionError(f"the build that is up does not tell which commit {name} is of")
    return commit


def make(app: str, channel: str, version: str = "", commit: str = "", date: str = "") -> dict[str, object]:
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
    return {
        "schema": SCHEMA,
        "app": app,
        "channel": channel,
        "version": version or None,
        "commit": commit or None,
        "date": date,
    }


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("out", type=Path)
    parser.add_argument("--app", required=True)
    parser.add_argument("--channel", required=True)
    parser.add_argument("--version", default="")
    parser.add_argument("--commit", default="")
    parser.add_argument("--date", default="")
    parser.add_argument("--file", action="append", default=[], type=Path)
    parser.add_argument("--kept", action="append", default=[], type=Path)
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--previous-sums", type=Path)
    parser.add_argument("--kept-out", type=Path)
    parser.add_argument("--missing", action="append", default=[])
    args = parser.parse_args(argv)
    try:
        doc = make(args.app, args.channel, args.version, args.commit, args.date)
        files = {path.name: {"commit": args.commit, "sha256": digest(path)} for path in args.file}
        if files and not args.commit:
            raise VersionError("--file needs --commit")
        lines = []
        for path in args.kept:
            if args.previous is None:
                raise VersionError("--kept needs --previous")
            sha256 = digest(path)
            commit = kept_commit(path.name, sha256, args.previous, args.previous_sums)
            files[path.name] = {"commit": commit, "sha256": sha256}
            lines.append(f"{path.name} {commit} {sha256}\n")
        if files:
            doc["files"] = files
        if args.missing:
            doc["missing"] = args.missing
        if args.kept_out is not None:
            args.kept_out.write_bytes("".join(lines).encode("utf-8"))
    except (VersionError, OSError, ValueError, AttributeError) as err:
        print(f"version_json.py: {err}", file=sys.stderr)
        return 1
    args.out.write_bytes((json.dumps(doc, indent=2) + "\n").encode("utf-8"))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
