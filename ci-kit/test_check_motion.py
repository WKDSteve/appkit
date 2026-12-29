"""Tests of check_motion.py: python -m unittest discover -s ci-kit -p "test_*.py" """

from __future__ import annotations

import contextlib
import io
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

KIT = Path(__file__).resolve().parent
sys.path.insert(0, str(KIT))

import check_motion as motion  # noqa: E402

CLEAN = """
.a { transition: opacity var(--motion-fast) var(--ease-enter), translate var(--motion-fast); }
.a { transition-behavior: allow-discrete; }
.b { animation: kit-spin var(--motion-spin) var(--ease-move) infinite; }
.c { transition: none !important; animation: none; }
.d { transition: opacity 0s; transition-delay: 0ms; }
.e { transition: var(--whole); }
.f { width: 200px; margin: 0; top: 1px; transition-property: opacity, transform; }
@keyframes kit-spin { from { opacity: 0; translate: 0 8px; } to { rotate: 1turn; } }
"""


def css(text, tokens=False):
    return [(rule, words) for _, rule, words in motion.findings("ui/src/x.css", text, tokens)]


def svelte(text):
    return [rule for _, rule, _ in motion.findings("ui/src/X.svelte", text)]


class Rules(unittest.TestCase):
    def test_a_page_on_tokens_is_clean(self):
        self.assertEqual(css(CLEAN), [])
        self.assertEqual(svelte(f"<p>transition: all 200ms;</p>\n<style>{CLEAN}</style>"), [])

    def test_a_time_or_a_curve_written_out(self):
        for value, said in [
            ("transition: opacity 200ms var(--e)", "200ms"),
            ("transition: opacity .2s", ".2s"),
            ("transition: opacity var(--t) ease", "ease"),
            ("transition: opacity var(--t) ease-in-out", "ease-in-out"),
            ("transition: opacity var(--t) cubic-bezier(0.2, 0, 0, 1)", "cubic-bezier(...)"),
            ("transition: opacity var(--t, 200ms)", "200ms"),
            ("transition-duration: 1s", "1s"),
            ("transition-delay: 300ms", "300ms"),
            ("transition-timing-function: linear", "linear"),
            ("-webkit-transition: opacity 1s", "1s"),
            ("animation: spin 0.9s linear infinite", "0.9s linear"),
            ("animation-timing-function: steps(4)", "steps(...)"),
        ]:
            with self.subTest(value=value):
                self.assertEqual(css(f".a {{ {value}; }}"), [("time", f"{value.split(':')[0]}: {said}")])

    def test_a_custom_property_does_not_hide_a_number_but_the_tokens_hold_them(self):
        text = ":root { --mine: 200ms; --curve: cubic-bezier(0, 0, 1, 1); --ease: ease; --gap: 2rem; }"
        self.assertEqual([rule for rule, _ in css(text)], ["time", "time"])
        self.assertEqual(css(text, tokens=True), [])
        self.assertEqual([rule for rule, _ in css(".a { transition: opacity 1s; }", tokens=True)], ["time"])

    def test_transition_of_everything(self):
        for value in ["transition: all var(--t)", "transition-property: all", "transition: opacity var(--t), var(--t) var(--e)"]:
            with self.subTest(value=value):
                self.assertEqual([rule for rule, _ in css(f".a {{ {value} }}")], ["all"])
        self.assertEqual([rule for rule, _ in css(".a { transition: 200ms; }")], ["all", "time"])

    def test_what_costs_a_layout(self):
        names = "width height top left right bottom margin padding max-height margin-top padding-inline inset block-size grid-template-rows"
        for name in names.split():
            with self.subTest(name=name):
                self.assertEqual([rule for rule, _ in css(f".a {{ transition: opacity var(--t), {name} var(--t); }}")], ["layout"])
                self.assertEqual([rule for rule, _ in css(f".a {{ transition-property: {name}; }}")], ["layout"])
                self.assertEqual([rule for rule, _ in css(f"@keyframes a {{ from {{ {name}: 0 }} }}")], ["layout"])
        self.assertEqual(css(".a { transition: border-top-color var(--t), outline-width var(--t); }"), [])

    def test_a_rule_after_keyframes_is_not_part_of_them(self):
        self.assertEqual(css("@keyframes a { from { opacity: 0; } }\n.a { width: 1px; }"), [])

    def test_the_line_and_what_is_no_css(self):
        text = "/* transition: all 1s; */\n.a::before {\n  content: 'transition: all 1s;';\n  transition: opacity 1s;\n}\n"
        self.assertEqual(motion.findings("a.css", text), [(4, "time", "transition: 1s")])
        self.assertEqual(svelte("<script>const a = 'transition: all 1s;';</script><!-- <i style=\"transition: all 1s\"> -->"), [])
        self.assertEqual(svelte("<script>const a = '<i style=\"transition: all 1s\">';</script>"), [])

    def test_every_place_of_a_component(self):
        for text in [
            "<style>.a { transition: opacity 1s; }</style>",
            '<p style="transition: opacity 1s">x</p>',
            '<p style="width: {w}px; transition: opacity 1s">x</p>',
            "<p style={`transition: opacity 1s`}>x</p>",
            '<p style:transition="opacity 1s">x</p>',
            "<p style:transition-duration={'1s'}>x</p>",
            "<p transition:fade={{ duration: 200 }}>x</p>",
            "<p in:fly|global={{ y: 8, duration: 200 }}>x</p>",
            "<p animate:flip={{ delay: 50 }}>x</p>",
        ]:
            with self.subTest(text=text):
                self.assertEqual(svelte(text), ["time"])
        self.assertEqual(svelte("<p transition:fade={{ duration: base() }} style:width=\"10px\">x</p>"), [])


class Run(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="appkit-")
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        subprocess.run(["git", "init", "-q", str(self.root)], check=True)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(self.root)

    def write(self, path, text):
        file = self.root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")
        subprocess.run(["git", "add", path], check=True, capture_output=True)

    def run_check(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = motion.main(list(args))
        return code, out.getvalue()

    def test_clean_found_and_nothing_read(self):
        self.write("ui/src/a.css", CLEAN)
        self.assertEqual(self.run_check(), (0, ""))
        self.write("ui/src/b.css", ".b {\n  transition: all 1s;\n}\n")
        code, said = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("ui/src/b.css:2: time: transition: 1s", said)
        self.assertIn("ui/src/b.css:2: all:", said)
        self.assertEqual(self.run_check("--root", "elsewhere")[0], 2)

    def test_the_allow_list_holds_the_number_and_a_reason(self):
        self.write("ui/src/b.css", ".b { transition: opacity 1s; }\n")
        self.write("tools/motion.allow", "ui/src/b.css 1 a spinner turns evenly\n")
        self.assertEqual(self.run_check(), (0, ""))
        self.write("ui/src/b.css", ".b { transition: opacity 1s; }\n.c { transition: opacity 2s; }\n")
        code, said = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("2 finding(s), the allow file says 1", said)
        self.write("ui/src/b.css", ".b { color: red; }\n")
        code, said = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("remove the entry", said)
        self.write("tools/motion.allow", "ui/src/b.css 1\n")
        self.assertEqual(self.run_check()[0], 2)

    def test_the_tokens_file(self):
        self.write("ui/src/tokens.css", ":root { --motion-fast: 120ms; }\n")
        self.assertEqual(self.run_check()[0], 1)
        self.assertEqual(self.run_check("--tokens", "ui/src/tokens.css"), (0, ""))

    def test_the_action_runs_the_check_of_the_pinned_kit(self):
        action = (KIT / "motion" / "action.yml").read_text(encoding="utf-8")
        self.assertIn("github.action_path }}/../check_motion.py", action)


if __name__ == "__main__":
    unittest.main()
