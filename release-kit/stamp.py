#!/usr/bin/env python3
"""Stamp an install script of the release kit for one app and one channel.

The scripts in release-kit/scripts carry a block between the lines `release-kit:stamp:begin` and
`release-kit:stamp:end` that holds empty values (`$StampRepo = ''` in install.ps1,
`STAMP_REPO=""` in install.sh). The publish action fills them for the release it attaches the
script to, so a script downloaded from a release knows its repository, its app and its channel
(that release, or the rolling build `latest`) and runs without parameters.

    stamp.py SOURCE OUT --repo OWNER/NAME --channel latest|nightly|stable|vX.Y.Z --app NAME --kind KIND
             --program NAME [--release-asset NAME] [--rolling-asset NAME]
             [--release-companion NAME] [--rolling-companion NAME]   # install.ps1 of a hub only
             [--attested 1]   # the files of this release are attested

A value may hold letters, digits and `._-/{}` only: it ends up in a URL, a file name and a line of
a script, and nothing in it may need quoting.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

BEGIN = "release-kit:stamp:begin"
END = "release-kit:stamp:end"

# The kinds each script can install.
KINDS = {
    ".ps1": ("hub", "nsis", "inno"),
    ".sh": ("hub", "appimage", "app"),
}

# What only install.sh stamps: the build of a Mac, when it is not the one of the other Unix systems (a Linux
# AppImage beside a macOS app). The same four values as the first set, for macOS.
MACOS_FIELDS = {
    "macos_kind": "STAMP_MACOS_KIND",
    "macos_program": "STAMP_MACOS_PROGRAM",
    "macos_release_asset": "STAMP_MACOS_RELEASE_ASSET",
    "macos_rolling_asset": "STAMP_MACOS_ROLLING_ASSET",
}
MACOS_KINDS = ("", "app")

# What only install.ps1 stamps: the second file of a hub, which the script puts beside the program before it installs.
WINDOWS_FIELDS = {
    "release_companion": "StampReleaseCompanion",
    "rolling_companion": "StampRollingCompanion",
}

# Option name -> variable of the script (PowerShell, sh).
FIELDS = {
    "repo": ("StampRepo", "STAMP_REPO"),
    "channel": ("StampChannel", "STAMP_CHANNEL"),
    "app": ("StampApp", "STAMP_APP"),
    "kind": ("StampKind", "STAMP_KIND"),
    "program": ("StampProgram", "STAMP_PROGRAM"),
    "release_asset": ("StampReleaseAsset", "STAMP_RELEASE_ASSET"),
    "rolling_asset": ("StampRollingAsset", "STAMP_ROLLING_ASSET"),
    # "1" when the release is attested: the script then refuses a file GitHub has no attestation for.
    "attested": ("StampAttested", "STAMP_ATTESTED"),
}

ROLLING = ("latest", "nightly", "stable")
PLAIN = re.compile(r"^[A-Za-z0-9._{}/-]*$")
REPO = re.compile(r"^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$")
CHANNEL = re.compile(r"^(latest|nightly|stable|v[0-9]+\.[0-9]+\.[0-9]+[A-Za-z0-9.-]*)$")
WORD = re.compile(r"^[A-Za-z0-9._-]+$")


class StampError(Exception):
    pass


def check(values: dict[str, str], suffix: str) -> None:
    """Refuse a value that is not what its field may hold."""
    for name, value in values.items():
        if name.startswith("macos_") and suffix != ".sh" and value:
            raise StampError(f"--{name.replace('_', '-')} is for install.sh only")
        if name in WINDOWS_FIELDS and value:
            if suffix != ".ps1" or values["kind"] != "hub":
                raise StampError(f"--{name.replace('_', '-')} is for install.ps1 of the kind hub only")
            if "/" in value:
                raise StampError(f"--{name.replace('_', '-')} is a file name, not a path")
            if value.lower() == values[name.replace("companion", "asset")].lower():
                raise StampError(f"--{name.replace('_', '-')} is the program itself")
        if not PLAIN.fullmatch(value):
            raise StampError(f"--{name.replace('_', '-')} has a character that is not allowed: {value!r}")
    if not REPO.fullmatch(values["repo"]):
        raise StampError("--repo must be OWNER/NAME")
    if not CHANNEL.fullmatch(values["channel"]):
        raise StampError("--channel must be latest, nightly, stable or vX.Y.Z")
    if not WORD.fullmatch(values["app"]):
        raise StampError("--app must be a plain word")
    if values.get("attested", "") not in ("", "1"):
        raise StampError("--attested is 1 (or empty)")
    mac = values.get("macos_kind", "")
    if mac not in MACOS_KINDS:
        raise StampError(f"--macos-kind is app (or empty), not {mac!r}")
    for name in ("macos_program", "macos_release_asset", "macos_rolling_asset"):
        if values.get(name, "") and not mac:
            raise StampError(f"--{name.replace('_', '-')} is given without --macos-kind")
    if mac:
        if not values.get("macos_program", "").endswith(".app") or not WORD.fullmatch(values["macos_program"]):
            raise StampError("--macos-program is the name of the app folder, ending in .app")
        mac_asset = values.get("macos_rolling_asset", "") if values["channel"] in ROLLING else values.get("macos_release_asset", "")
        if mac_asset == "":
            which = "--macos-rolling-asset" if values["channel"] in ROLLING else "--macos-release-asset"
            raise StampError(f"{which} is needed for the channel {values['channel']}")
        for name in ("macos_release_asset", "macos_rolling_asset"):
            if "/" in values.get(name, ""):
                raise StampError(f"--{name.replace('_', '-')} is a file name, not a path")
    if values["kind"] == "" and not mac:
        raise StampError(f"--kind of a {suffix} script is one of {', '.join(KINDS[suffix])}")
    if values["kind"] == "app" and mac:
        raise StampError("--kind app is for the macos-* inputs (--macos-kind app)")
    if values["kind"] not in KINDS[suffix] and not (values["kind"] == "" and mac):
        raise StampError(f"--kind of a {suffix} script is one of {', '.join(KINDS[suffix])}")
    # A hub archive and an AppImage need the name of the program; a setup names itself.
    needs_program = values["kind"] in ("hub", "appimage", "app")
    if (needs_program or values["program"]) and not WORD.fullmatch(values["program"]):
        raise StampError("--program must be a plain file name")
    if values["kind"] == "":
        return
    asset = values["rolling_asset"] if values["channel"] in ROLLING else values["release_asset"]
    if asset == "":
        which = "--rolling-asset" if values["channel"] in ROLLING else "--release-asset"
        raise StampError(f"{which} is needed for the channel {values['channel']}")
    for name in ("release_asset", "rolling_asset"):
        if "/" in values[name]:
            raise StampError(f"--{name.replace('_', '-')} is a file name, not a path")


def stamp(text: str, suffix: str, values: dict[str, str]) -> str:
    """Return the script with the stamp block filled; every field must be there exactly once."""
    if suffix not in KINDS:
        raise StampError(f"cannot stamp a {suffix or 'nameless'} file (only .ps1 and .sh)")
    check(values, suffix)
    lines = text.splitlines(keepends=True)
    try:
        start = next(i for i, line in enumerate(lines) if BEGIN in line)
        end = next(i for i, line in enumerate(lines) if END in line and i > start)
    except StopIteration:
        raise StampError("the script has no stamp block") from None
    column = 0 if suffix == ".ps1" else 1
    seen: set[str] = set()
    fields = dict(FIELDS)
    if suffix == ".sh":
        fields.update({name: ("", var) for name, var in MACOS_FIELDS.items()})
    else:
        fields.update({name: (var, "") for name, var in WINDOWS_FIELDS.items()})
    for i in range(start + 1, end):
        for field, names in fields.items():
            var = names[column]
            if suffix == ".ps1":
                pattern = re.compile(r"^(\s*\$" + var + r" = )''(\r?\n?)$")
                quote = "'"
            else:
                pattern = re.compile(r"^(\s*" + var + r'=)""(\r?\n?)$')
                quote = '"'
            match = pattern.match(lines[i])
            if match:
                if field in seen:
                    raise StampError(f"{var} is twice in the stamp block")
                seen.add(field)
                lines[i] = f"{match.group(1)}{quote}{values.get(field, '')}{quote}{match.group(2)}"
    missing = [fields[f][column] for f in fields if f not in seen]
    if missing:
        raise StampError(f"the stamp block has no empty {', '.join(missing)} (stamped already?)")
    return "".join(lines)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("source", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--channel", required=True)
    parser.add_argument("--app", required=True)
    parser.add_argument("--kind", default="")
    parser.add_argument("--program", required=True)
    parser.add_argument("--release-asset", default="")
    parser.add_argument("--rolling-asset", default="")
    parser.add_argument("--attested", default="")
    for name in (*MACOS_FIELDS, *WINDOWS_FIELDS):
        parser.add_argument("--" + name.replace("_", "-"), default="")
    args = parser.parse_args(argv)
    values = {field: getattr(args, field) for field in (*FIELDS, *MACOS_FIELDS, *WINDOWS_FIELDS)}
    try:
        # Bytes in, bytes out: the line endings and the encoding of the script stay as they are.
        text = args.source.read_bytes().decode("utf-8")
        out = stamp(text, args.source.suffix, values)
    except (StampError, OSError, UnicodeDecodeError) as err:
        print(f"stamp.py: {err}", file=sys.stderr)
        return 1
    args.out.write_bytes(out.encode("utf-8"))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
