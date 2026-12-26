#!/usr/bin/env python3
"""Fail when a GitHub Action of someone else is not named by a full commit SHA.

A tag or a branch of an action can be moved by whoever owns it, so `uses: owner/repo@v1` runs other code tomorrow than
today. Foreign is every reference but `WKDSteve/*` and a local `./` one, `actions/*` included. It has to be
`owner/repo[/path]@<40 hex digits>` (`docker://image@sha256:<64 hex digits>` for an image), a reusable workflow too.

Read are the tracked files (`git ls-files`) GitHub can run: `*.yml` / `*.yaml` below `.github/workflows/` of the root,
and every `action.yml` / `action.yaml`. Test data is told apart by its place: a workflow anywhere else is none, and an
action file below a `testdata` or `fixtures` folder is read only when a `./` reference of a read file names it.

It is a scan of the lines, no YAML parser (standard library only): `uses:` as a key of a block or of a flow collection,
its value on the same line or on the next, outside comments and block scalars (`run: |`). The scan is that of the rule
ACT-01 of testing.nvim. A quoted or plain text that runs over several lines is read line by line.

check_ci.py holds one workflow to more than this (every action on a commit). `--held <that workflow>` leaves the lines it
refuses to it, so that one fault is said once.

    python check_action_pins.py [--root .] [--held .github/workflows/ci.yml]

Exit 0: every foreign action is pinned. Exit 1: the places are listed (file, line). Exit 2: git cannot be asked, a file
cannot be read, or there is no file to read.
"""

from __future__ import annotations

import argparse
import posixpath
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_ci  # noqa: E402

# The owner whose actions are not foreign (lower case: GitHub does not tell the case apart).
OWN_OWNER = "wkdsteve"
ACTION_NAMES = ("action.yml", "action.yaml")
TEST_DATA = {"testdata", "fixtures"}

PINNED = re.compile(r"[^@]+@[0-9a-fA-F]{40}")
PINNED_IMAGE = re.compile(r"docker://.+@sha256:[0-9a-fA-F]{64}")
LEAD = re.compile(r"[\s\-]*")
# anchors and tags in front of a key or a value (`- &step uses:`, `!!str`)
PROPERTIES = re.compile(r"(?:[&!]\S*\s+)+")
KEY = re.compile(r"""["']?uses["']?\s*:\s*""")
INDICATOR = re.compile(r"[|>][+\-0-9]*\s*")
# A reference is the whole scalar: `#`, `,`, `}` and `]` are part of a plain one outside a flow collection.
# The blanks of YAML are the space and the tab: a no-break space is a character of the reference like any other.
QUOTED = re.compile(r""""((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'""")
PLAIN = re.compile(r"[^ \t\"'#][^ \t]*")
PLAIN_IN_FLOW = re.compile(r"[^ \t\"'#,\[\]{}][^ \t,\[\]{}]*")
# The look-behind keeps a long line of blanks linear.
COMMENT = re.compile(r"(?<![ \t])[ \t]+#.*$")
# What may follow a closing quote: nothing or a comment, and in a flow collection what goes on with it.
AFTER_QUOTE = re.compile(r"[ \t]*$|[ \t]+#")
AFTER_QUOTE_IN_FLOW = re.compile(r"[ \t]*[,\]}]")


def foreign_and_loose(ref: str) -> bool:
    owner, slash, _ = ref.partition("/")
    # ASCII only: the Kelvin sign lowers to `k`
    own = bool(slash) and owner.isascii() and owner.lower() == OWN_OWNER
    if own or ref.startswith("./"):
        return False
    pattern = PINNED_IMAGE if ref.startswith("docker://") else PINNED
    return not pattern.fullmatch(ref)


def key_starts(body: str, depth: int) -> tuple[list[int], int]:
    """Where a key can start on a line, and how deep in a flow collection the line ends.

    A flow collection opens at the start of the line or right behind its first `:`; a brace or a comma anywhere else is
    text. One pass over the characters, quoted scalars and the comment left out.
    """
    starts = [0]
    quote = prev = None
    colons = i = 0
    while i < len(body):
        c = body[i]
        if quote:
            if c == "\\" and quote == '"':
                i += 1
            elif c == "'" and quote == "'" and body[i + 1 : i + 2] == "'":
                i += 1
            elif c == quote:
                quote, prev = None, c
        elif c == "#" and (i == 0 or body[i - 1].isspace()):
            break
        elif c in "&!" and (prev is None or prev in ":{[,?-"):
            # an anchor or a tag: what stands behind it decides
            if body.startswith("!<", i) and ">" in body[i:]:
                # a verbatim tag holds commas (`!<tag:yaml.org,2002:seq>`)
                i = body.index(">", i)
            while i + 1 < len(body) and body[i + 1] not in " \t,[]{}":
                i += 1
        elif c in "\"'" and (prev is None or prev in ":{[,?-"):
            quote = c
        elif c in "{[" and (depth > 0 or prev is None or (prev == ":" and colons == 1)):
            depth, prev = depth + 1, c
            starts.append(i + 1)
        elif c in "}]" and depth > 0:
            depth, prev = depth - 1, c
        elif c == "," and depth > 0:
            prev = c
            starts.append(i + 1)
        elif not c.isspace():
            colons += c == ":"
            prev = c
        i += 1
    return starts, depth


def value_below(lines: list[str], n: int, column: int) -> str:
    """The value of a `uses:` with nothing behind its colon: the next line with content, if it is indented below the
    key and is no key itself."""
    for line in lines[n + 1 :]:
        content = line.lstrip()
        if content and not content.startswith("#"):
            is_key = re.match(r"\S+:\s", content) or content.rstrip().endswith(":")
            if len(line) - len(content) > column and not is_key and not content.startswith("- "):
                return content
            return ""
    return ""


def reference(rest: str, flow: bool) -> str:
    """The reference that starts `rest`. What is no whole scalar on this line comes back with its reason behind it,
    which no pin matches: a quote that is not closed here (YAML goes on on the next line), or one with more behind it.
    """
    if not rest.startswith(('"', "'")):
        plain = (PLAIN_IN_FLOW if flow else PLAIN).match(rest)
        return plain[0] if plain else ""
    quoted = QUOTED.match(rest)
    if not quoted:
        return f"{rest} (the quote is not closed on its line)"
    tail = rest[quoted.end() :]
    if not (AFTER_QUOTE.match(tail) or flow and AFTER_QUOTE_IN_FLOW.match(tail)):
        return f"{rest} (more than the quoted reference)"
    return quoted[1] if quoted[1] is not None else quoted[2].replace("''", "'")


def block_column(lead: str, body: str) -> int | None:
    """The column a block scalar opened by this line has to be indented beyond, or None when it opens none."""
    if body.startswith("#"):
        return None
    header = COMMENT.sub("", body)
    # an anchor or a tag in front of the indicator (`run: !!str |`)
    header = re.sub(r":\s+[&!]\S+(?=\s+[|>])", ":", header)
    if re.search(r":\s+[|>][+\-0-9]*\s*$", header):
        return len(lead)
    # the scalar is the list item itself (`- |`), or stands alone below its key
    if INDICATOR.fullmatch(header):
        dash = lead.rfind("-")
        return dash if dash >= 0 else len(lead) - 1
    return None


def scan(text: str) -> list[tuple[int, str]]:
    """(line number, what stands behind `uses:` without quotes) for every `uses:` of a workflow or action file."""
    lines = [line.replace("\r", "") for line in text.split("\n")]
    found: list[tuple[int, str]] = []
    block: int | None = None
    depth = 0
    for n, line in enumerate(lines):
        lead = LEAD.match(line).group()
        body = line[len(lead) :]
        # the blanks alone decide: a line of a script may start with a dash
        if block is not None and (not line.strip() or len(line) - len(line.lstrip()) > block):
            continue
        deep = depth > 0
        starts, depth = key_starts(body, depth)
        for start in starts:
            at = len(body) - len(body[start:].lstrip())
            properties = PROPERTIES.match(body, at)
            if properties:
                at = properties.end()
            key = KEY.match(body, at)
            if not key:
                continue
            rest = body[key.end() :]
            value_properties = PROPERTIES.match(rest)
            if value_properties:
                rest = rest[value_properties.end() :]
            bare = "" if rest.startswith("#") else COMMENT.sub("", rest)
            if not bare or INDICATOR.fullmatch(bare):
                rest = value_below(lines, n, len(lead) + at)
            ref = reference(rest, bool(deep or start))
            if ref:
                found.append((n + 1, ref))
        block = block_column(lead, body)
    return found


def said_by_check_ci(line: str) -> bool:
    match = check_ci.USES.match(line)
    return bool(match and check_ci.unpinned(match[1]))


def tracked(root: Path) -> list[str]:
    out = subprocess.run(["git", "-C", str(root), "ls-files", "-z"], capture_output=True, check=True).stdout
    return [name for name in out.decode("utf-8", "surrogateescape").split("\0") if name]


def runnable(path: str) -> bool:
    if path.startswith(".github/workflows/"):
        return path.endswith((".yml", ".yaml"))
    parts = path.split("/")
    return parts[-1] in ACTION_NAMES and not TEST_DATA.intersection(parts[:-1])


def check(root: Path, held: str | None = None) -> tuple[int, int, list[str]]:
    """How many files and `uses:` were read, and the findings as `file:line: what`."""
    names = tracked(root)
    known = set(names)
    files = [name for name in names if runnable(name)]
    held = posixpath.normpath(held.replace("\\", "/")) if held else None
    seen = set(files)
    count = 0
    findings: list[str] = []
    for name in files:  # grows while it is read: what a `./` reference names is read as well
        text = (root / name).read_text(encoding="utf-8-sig")
        lines = text.split("\n")
        for number, ref in scan(text):
            count += 1
            if ref.startswith("./"):
                target = posixpath.normpath(ref)
                wanted = [target] if target.endswith((".yml", ".yaml")) else [
                    posixpath.normpath(posixpath.join(target, action)) for action in ACTION_NAMES
                ]
                for other in wanted:
                    if other in known and other not in seen:
                        seen.add(other)
                        files.append(other)
            if foreign_and_loose(ref) and not (name == held and said_by_check_ci(lines[number - 1])):
                findings.append(f"{name}:{number}: `uses: {ref}` is a foreign action that is not pinned to a commit")
    return len(files), count, findings


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--root", type=Path, default=Path("."))
    parser.add_argument("--held", help="the workflow check_ci.py holds: what it refuses there is not said again")
    args = parser.parse_args(argv)
    try:
        files, count, findings = check(args.root, args.held)
    except subprocess.CalledProcessError as e:
        print(f"check_action_pins: not checked: git ls-files: {e.stderr.decode('utf-8', 'replace').strip()}", file=sys.stderr)
        return 2
    except (OSError, UnicodeError) as e:
        print(f"check_action_pins: not checked: {e}", file=sys.stderr)
        return 2
    if not files:
        print("check_action_pins: not checked: git tracks no workflow and no action file here", file=sys.stderr)
        return 2
    for finding in findings:
        print(f"check_action_pins: {finding}", file=sys.stderr)
    if findings:
        print("check_action_pins: name the commit of the release, `uses: owner/repo@<40 hex digits> # <tag>` "
              "(`git ls-remote https://github.com/owner/repo <tag> <tag>^{}`, the `^{}` line wins)", file=sys.stderr)
        return 1
    print(f"check_action_pins: {count} `uses:` in {files} files, no foreign action without its commit")
    return 0


if __name__ == "__main__":
    sys.exit(main())
