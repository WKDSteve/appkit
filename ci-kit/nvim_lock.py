#!/usr/bin/env python3
"""Put the Neovim of `tools/nvim.lock` on the PATH of the job, after its SHA256 matched.

    nvim_lock.py [--lock tools/nvim.lock] [--dest DIR]

The lock holds `version`, `url` and `sha256` (key = value, `#` comments). The file is the official Windows build
(`nvim-win64.zip`) of a release of neovim/neovim; nothing of it is used before the checksum matched. Windows only:
the apps ship a Windows engine, and the other systems have no lock line for theirs.

Exit 0: `<dest>/nvim-win64/bin` was added to `GITHUB_PATH`. Exit 1: the checksum differs, the lock is wrong or the
URL is not a release of neovim/neovim. Exit 2: not Windows, or the download failed.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

ALLOWED = "https://github.com/neovim/neovim/releases/download/"


def read_lock(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, _, value = line.partition("=")
            values[key.strip()] = value.strip()
    return values


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--lock", default="tools/nvim.lock")
    parser.add_argument("--dest", default=None)
    args = parser.parse_args(argv)
    if os.name != "nt":
        print("ci-kit nvim: the lock holds the Windows build; use the runner's own Neovim elsewhere", file=sys.stderr)
        return 2
    lock = read_lock(Path(args.lock))
    url, want = lock.get("url", ""), lock.get("sha256", "").lower()
    if not url.startswith(ALLOWED) or len(want) != 64:
        print(f"ci-kit nvim: {args.lock} needs a url under {ALLOWED} and a 64 digit sha256", file=sys.stderr)
        return 1
    dest = Path(args.dest or os.environ.get("RUNNER_TEMP") or tempfile.gettempdir()) / "nvim-from-lock"
    dest.mkdir(parents=True, exist_ok=True)
    archive = dest / "nvim.zip"
    try:
        with urllib.request.urlopen(url, timeout=120) as response, archive.open("wb") as out:  # noqa: S310
            while chunk := response.read(1 << 20):
                out.write(chunk)
    except OSError as error:
        print(f"ci-kit nvim: download failed: {error}", file=sys.stderr)
        return 2
    got = hashlib.sha256(archive.read_bytes()).hexdigest()
    if got != want:
        print(f"ci-kit nvim: sha256 of {url} is {got}, the lock says {want}", file=sys.stderr)
        archive.unlink()
        return 1
    with zipfile.ZipFile(archive) as zipped:
        zipped.extractall(dest)
    bin_dir = dest / "nvim-win64" / "bin"
    if not (bin_dir / "nvim.exe").is_file():
        print(f"ci-kit nvim: {bin_dir}/nvim.exe is not in the archive", file=sys.stderr)
        return 1
    target = os.environ.get("GITHUB_PATH")
    if target:
        with open(target, "a", encoding="utf-8") as handle:
            handle.write(f"{bin_dir}\n")
    print(f"Neovim {lock.get('version', '?')} from {args.lock}: {bin_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
