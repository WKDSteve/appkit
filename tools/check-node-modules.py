#!/usr/bin/env python3
"""Report a pnpm node_modules that an install left half done.

On 2026-11-30 the node_modules of two apps held empty package folders below `.pnpm`
(playwright-core, axe-core) and no `.bin`: `vite` was "not found", and `pnpm install
--frozen-lockfile` stopped at the empty folder until it was removed. That is what an install cut
off between importing the packages and linking their commands leaves behind (a session's command
time limit, two installs in the same checkout at once). Nothing else says so: pnpm believes the
folder, and a test fails far from the cause.

    python tools/check-node-modules.py [DIR ...]

Each DIR is a folder with a package.json and a pnpm-lock.yaml (default: the working folder). It
checks, without changing anything:

  * every package folder `.pnpm/<id>/node_modules/<name>` (also `@scope/<name>`) holds files;
  * `node_modules/.bin` is there when package.json names dependencies;
  * `node_modules/.pnpm/lock.yaml` exists (pnpm writes it at the end of an install).

A DIR without node_modules is no finding (nothing was installed there). Each finding names the
repair: remove the empty folders, then `pnpm install --frozen-lockfile` in that DIR (nothing new is
added; it installs what the lock file holds).

Exit 0: whole. Exit 1: findings. Exit 2: a DIR is no pnpm project.
"""

import argparse
import json
import os
import sys
from pathlib import Path


def has_dependencies(package_json: Path) -> bool:
    try:
        data = json.loads(package_json.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    return any(data.get(key) for key in ("dependencies", "devDependencies", "optionalDependencies"))


def empty_packages(modules: Path) -> list[Path]:
    """The package folders below `.pnpm` that hold nothing. A link (pnpm links the dependencies of a package
    beside it) is not followed: only the folder of the package itself counts."""
    found = []
    store = modules / ".pnpm"
    if not store.is_dir():
        return found
    for entry in sorted(store.iterdir()):
        inner = entry / "node_modules"
        if not entry.is_dir() or not inner.is_dir():
            continue
        for name in sorted(inner.iterdir()):
            folders = sorted(name.iterdir()) if name.name.startswith("@") and is_real_dir(name) else [name]
            for folder in folders:
                if is_real_dir(folder) and not any(folder.iterdir()):
                    found.append(folder)
    return found


def is_real_dir(path: Path) -> bool:
    """A folder, not a link or a junction to one."""
    if path.is_symlink() or not path.is_dir():
        return False
    is_junction = getattr(path, "is_junction", None)
    return not (is_junction and is_junction())


def problems(project: Path) -> list[str]:
    modules = project / "node_modules"
    if not modules.is_dir():
        return []
    found = [f"empty package folder: {p}" for p in empty_packages(modules)]
    if has_dependencies(project / "package.json") and not (modules / ".bin").is_dir():
        found.append(f"no {modules / '.bin'}: the commands of the packages (vite, svelte-check) are missing")
    if (modules / ".pnpm").is_dir() and not (modules / ".pnpm" / "lock.yaml").is_file():
        found.append(f"no {modules / '.pnpm' / 'lock.yaml'}: the last install did not finish")
    return found


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("dirs", nargs="*", default=[os.getcwd()], help="pnpm projects (default: the working folder)")
    args = parser.parse_args(argv)
    bad = False
    for given in args.dirs:
        project = Path(given)
        if not (project / "package.json").is_file() or not (project / "pnpm-lock.yaml").is_file():
            print(f"{project}: no package.json with a pnpm-lock.yaml", file=sys.stderr)
            return 2
        found = problems(project)
        for line in found:
            print(f"{project}: {line}")
        if found:
            bad = True
            print(f"{project}: repair: remove the empty folders, then `pnpm install --frozen-lockfile` there")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
