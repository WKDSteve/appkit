#!/usr/bin/env python3
"""archive_has.py ARCHIVE NAME: exit 0 when the .tar.gz or .zip holds a file called NAME (at the top or in one folder)."""
import sys
import tarfile
import zipfile


def names(path: str) -> list[str]:
    if path.endswith(".zip"):
        with zipfile.ZipFile(path) as z:
            return z.namelist()
    with tarfile.open(path, "r:gz") as t:
        return [m.name for m in t.getmembers() if m.isfile()]


def has(path: str, name: str) -> bool:
    for entry in names(path):
        parts = [p for p in entry.replace(chr(92), "/").split("/") if p not in ("", ".")]
        if parts and parts[-1] == name and len(parts) <= 2:
            return True
    return False


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: archive_has.py ARCHIVE NAME", file=sys.stderr)
        return 2
    try:
        return 0 if has(argv[0], argv[1]) else 1
    except (OSError, tarfile.TarError, zipfile.BadZipFile) as err:
        print(f"cannot read {argv[0]}: {err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
