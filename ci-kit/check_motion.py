#!/usr/bin/env python3
"""Fail when the CSS of a page moves something with a time or a curve of its own, or moves what costs a layout.

Durations and curves come from tokens, so that every app moves alike and a change is made in one place. This reads the
tracked .css and .svelte files under the given folders and refuses, in declarations of a stylesheet, a <style> block, a
style="..." attribute and a Svelte `style:` directive:

  time     a time or a curve that is written out (`200ms`, `ease-out`, `cubic-bezier(...)`) in a `transition` or an
           `animation` (short or long form), also as the fallback of a `var()`, and in a custom property (else the number
           just gets a name). A zero is no duration and passes.
  all      `transition: all`, also where no property is named (`transition: 200ms` means all of them).
  layout   a `transition` or `@keyframes` over a size, a place, a margin, a padding or the tracks of a grid: the page is
           laid out again for every picture. `transform` and `opacity` are not.

A transition of Svelte in the markup (`transition:fade={{ duration: 200 }}`) counts as `time`. Not looked at: the script
part of a component and .ts files (`element.animate(...)`), comments and strings.

    python ci-kit/check_motion.py --root ui/src [--tokens ui/src/palette.css] [--allow tools/motion.allow]

`--tokens` names a file that defines the tokens (repeatable): a custom property there may hold a time or a curve, its
other declarations are read like any. Places that stay are listed in the allow file, one line per file: the path, the
number of findings, the reason. More or fewer findings than listed is a failure, so the list cannot go stale.

Exit 0: clean. Exit 1: the places are listed. Exit 2: the allow file or git could not be read, or no .css or .svelte file
was found under the roots (a wrong root checks nothing, and that is no pass).
"""

from __future__ import annotations

import argparse
import importlib.util
import os
import re
import sys
from pathlib import Path


def tool(name):
    """A checker of appkit's tools/, which lies beside this folder in the pinned appkit too."""
    path = Path(__file__).resolve().parent.parent / "tools" / f"{name}.py"
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


css_of = tool("check-color-literals")  # how a component and a stylesheet are read
read_allow = tool("check-process-starts").read_allow

DECLARATION = re.compile(r"(?<![\w-])(-{0,2}[a-zA-Z_][\w-]*)\s*:\s*([^;{}]*)(?=[;}])")
MOVES = re.compile(r"^(?:-(?:webkit|moz)-)?(transition|animation)(?:-(duration|delay|timing-function|property|behavior|name))?$")
TIME = re.compile(r"(?<![\w.#-])(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?m?s\b", re.I)
CURVE_FUNCTION = re.compile(r"(?<![\w-])(?:cubic-bezier|steps|linear)\(", re.I)
CURVE_WORD = re.compile(r"(?<![\w-])(?:ease(?:-in)?(?:-out)?|linear|step-start|step-end)(?![\w(-])", re.I)
LAYOUT = re.compile(
    r"^(?:(?:min-|max-)?(?:width|height|inline-size|block-size)|top|right|bottom|left"
    r"|(?:inset|margin|padding)(?:-[a-z-]+)?|grid-template(?:-[a-z]+)?)$",
    re.I,
)
KEYFRAMES = re.compile(r"@(?:-webkit-|-moz-)?keyframes\b[^{};]*\{", re.I)
STYLE_DIRECTIVE = re.compile(r"(?<![\w-])style:([\w-]+)(?:\|important)?\s*=\s*" + css_of.VALUE)
SVELTE_MOVE = re.compile(r"(?<![\w-])(?:transition|in|out|animate):[\w.]+(?:\|\w+)*\s*=\s*" + css_of.VALUE)
SVELTE_TIME = re.compile(r"\b(?:duration|delay)\s*:\s*\d*[1-9]")
# Words of a `transition` that name no property.
NO_PROPERTY = {"allow-discrete", "normal"}
WHOLE_VALUE = {"none", "inherit", "initial", "unset", "revert", "revert-layer"}


def split(value):
    """The parts of a list, cut at the commas that are in no bracket."""
    parts, depth, start = [], 0, 0
    for at, char in enumerate(value):
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
        elif char == "," and depth == 0:
            parts.append(value[start:at])
            start = at + 1
    return [part.strip() for part in [*parts, value[start:]] if part.strip()]


def without_functions(value):
    """A value without its functions (`var(--a, 1s)`, `calc(...)`), each replaced by a space."""
    before = None
    while before != value:
        before = value
        value = re.sub(r"[\w-]*\([^()]*\)", " ", value)
    return value


def written_out(value, words):
    """The times and curves written out in a value; `words`: whether `ease` and the like are curves here."""
    found = [(m.start(), m.group()) for m in TIME.finditer(value) if re.search(r"[1-9]", re.split("e", m.group(), flags=re.I)[0])]
    found += [(m.start(), m.group() + "...)") for m in CURVE_FUNCTION.finditer(value)]
    if words:
        found += [(m.start(), m.group()) for m in CURVE_WORD.finditer(value)]
    return [text for _, text in sorted(found)]


def moved(value):
    """The properties a `transition` or `transition-property` moves; `all` for a part that names none."""
    names = []
    for part in split(value.replace("!important", "")):
        words = [w for w in without_functions(part).split() if not TIME.fullmatch(w) and not CURVE_WORD.fullmatch(w)]
        words = [w.lower() for w in words if w.lower() not in NO_PROPERTY]
        if words:
            names += [w for w in words if w not in WHOLE_VALUE and not re.fullmatch(r"[\d.]+m?s", w)]
        elif not re.fullmatch(r"var\([^()]*\)", part):  # one var() alone may hold the whole transition
            names.append("all")
    return names


def judged(name, value, tokens=False):
    """What is wrong with one declaration, as (rule, text) pairs."""
    if name.startswith("--"):
        found = [] if tokens else written_out(value, words=False)
        return [("time", f"{name}: {' '.join(found)}")] if found else []
    kind = MOVES.match(name.lower())
    if not kind:
        return []
    problems = []
    part = kind.group(2)
    if part not in ("property", "behavior", "name"):
        found = written_out(value, words=True)
        if found:
            problems.append(("time", f"{name}: {' '.join(found)}"))
    if kind.group(1) == "transition" and part in (None, "property"):
        names = moved(value)
        if "all" in names:
            problems.append(("all", f"{name} moves every property: name those that move"))
        layout = [n for n in names if LAYOUT.match(n)]
        if layout:
            problems.append(("layout", f"{name} moves {', '.join(layout)}"))
    return problems


def keyframe_blocks(css):
    """The (start, end) of the inside of every @keyframes."""
    blocks = []
    for head in KEYFRAMES.finditer(css):
        depth, at = 1, head.end()
        while at < len(css) and depth:
            depth += {"{": 1, "}": -1}.get(css[at], 0)
            at += 1
        blocks.append((head.end(), at))
    return blocks


def of_css(css, offset, tokens=False):
    """The (offset, rule, text) of every finding in a piece of CSS."""
    masked = css_of.CSS_NOISE.sub(css_of.blank, css) + ";"
    blocks = keyframe_blocks(masked)
    found = []
    for declaration in DECLARATION.finditer(masked):
        name, value = declaration.group(1), declaration.group(2)
        at = declaration.start()
        found += [(offset + at, rule, text) for rule, text in judged(name, value, tokens)]
        if LAYOUT.match(name) and any(start <= at < end for start, end in blocks):
            found.append((offset + at, "layout", f"keyframes move {name}"))
    return found


def of_svelte(text, tokens=False):
    text = css_of.HTML_COMMENT.sub(css_of.blank, css_of.SCRIPT.sub(css_of.blank, text))
    found = []
    for block in css_of.STYLE_BLOCK.finditer(text):
        found += of_css(block.group(1), block.start(1), tokens)
    markup = css_of.STYLE_BLOCK.sub(css_of.blank, text)
    for attribute in css_of.STYLE_ATTRIBUTE.finditer(markup):
        # an expression inside is read as a value it stands for: blanked in a quoted text, its strings when it is all
        value = attribute.group(1)
        if value.startswith("{"):
            for string in re.finditer(r"[`'\"]([^`'\"]*)[`'\"]", value):
                found += of_css(string.group(1), attribute.start(1) + string.start(1), tokens)
        else:
            found += of_css(css_of.EXPRESSION.sub(css_of.blank, value[1:-1]), attribute.start(1) + 1, tokens)
    for directive in STYLE_DIRECTIVE.finditer(markup):
        value = re.sub(r"[`'\"{}]", " ", directive.group(2))
        found += [(directive.start(), rule, words) for rule, words in judged(directive.group(1), value, tokens)]
    for move in SVELTE_MOVE.finditer(markup):
        if SVELTE_TIME.search(move.group(1)):
            found.append((move.start(), "time", " ".join(move.group().split())))
    return found


def findings(path, text, tokens=False):
    """The (line, rule, text) of every finding of one file, in its order."""
    found = of_svelte(text, tokens) if path.endswith(".svelte") else of_css(text, 0, tokens)
    return [(text.count("\n", 0, at) + 1, rule, words) for at, rule, words in sorted(found)]


def compare(files, allowed):
    """What the files hold ({path: findings}) against the allow list; the texts of the problems."""
    problems = []
    for path in sorted(files):
        found = [f"{path}:{line}: {rule}: {words}" for line, rule, words in files[path]]
        if path in allowed and len(found) == allowed[path][0]:
            continue
        if path in allowed:
            problems.append(f"{path}: {len(found)} finding(s), the allow file says {allowed[path][0]}:")
            found = [f"  {line}" for line in found]
        problems += found
    problems += [f"{path}: in the allow file, but nothing was found in it (remove the entry)" for path in sorted(allowed) if path not in files]
    return problems


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--root", action="append", default=[], help="a folder to read (repeatable, default ui/src)")
    parser.add_argument("--tokens", action="append", default=[], help="a file that defines the tokens (repeatable)")
    parser.add_argument("--allow", default="tools/motion.allow", help="the allow file, from the top of the repository")
    args = parser.parse_args(argv)
    roots = args.root or ["ui/src"]
    top, tracked = css_of.tracked_files()
    allowed, problems = read_allow(os.path.join(top, args.allow))
    if problems:
        print("\n".join(problems), file=sys.stderr)
        return 2
    tokens = {css_of.normal(path) for path in args.tokens}
    read, files = 0, {}
    for path in tracked:
        if not css_of.checked(path, roots, []):
            continue
        try:
            text = Path(top, path).read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        read += 1
        found = findings(path, text, path in tokens)
        if found:
            files[path] = found
    if read == 0:
        print(f"no tracked .css or .svelte file under {', '.join(roots)}: nothing was checked", file=sys.stderr)
        return 2
    problems = compare(files, allowed)
    if problems:
        print("\n".join(problems))
        print("take the time and the curve from a token, and move transform or opacity only", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    # Redirected on Windows, stdout has the code page: a character outside it (a file name) is printed escaped then.
    sys.stdout.reconfigure(errors="backslashreplace")
    sys.exit(main())
