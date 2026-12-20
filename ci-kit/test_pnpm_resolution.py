"""Tests of the pnpm resolution check of the CI kit: the forms of the four apps, and each way the lock can go wrong.

    python -m unittest discover -s ci-kit -p "test_*.py" -v
"""

from __future__ import annotations

import io
import sys
import tempfile
import unittest
import unittest.mock
from pathlib import Path

KIT = Path(__file__).resolve().parent
sys.path.insert(0, str(KIT))

import check_pnpm_resolution as check  # noqa: E402

LOCKS = KIT / "testdata" / "pnpm-locks"
TAR = "https://codeload.github.com/WKDSteve/appkit/tar.gz/3e0e19e6c3a5fc5330a888a4a288adf1854c50bf"


def lock(name: str) -> str:
    return (LOCKS / name).read_text(encoding="utf-8")


class Forms(unittest.TestCase):
    def test_the_lock_of_every_app_passes(self):
        # hub writes `gitHosted: true` as well, rules takes appkit-ui alone, tasks and testing both packages.
        for name in sorted(p.name for p in LOCKS.glob("*.yaml")):
            with self.subTest(lock=name):
                self.assertEqual(check.problems(lock(name)), [])

    def test_the_packages_come_from_the_lock_not_from_a_list(self):
        self.assertEqual(check.read_packages(lock("rules-ui-only.yaml")), {"appkit-ui": {"ui-kit"}})
        self.assertEqual(
            check.read_packages(lock("tasks.yaml")), {"appkit-ui": {"ui-kit"}, "appkit-web": {"web-kit"}}
        )
        # a package the kit gains later is checked without a change here
        text = lock("tasks.yaml").replace("appkit-web", "appkit-extra").replace("web-kit", "extra-kit")
        self.assertIn("appkit-extra", check.read_packages(text))
        broken = text.replace("path: extra-kit, ", "")
        self.assertEqual(len(check.problems(broken)), 1)

    def test_the_git_url_form_passes(self):
        git = "git+https://github.com/WKDSteve/appkit.git"
        text = lock("rules-ui-only.yaml").replace(f"{TAR}#path:ui-kit", f"{git}#" + "3e0e19e6c3a5fc5330a888a4a288adf1854c50bf&path:ui-kit")
        self.assertEqual(check.problems(text), [])
        self.assertEqual(len(check.problems(text.replace("path: ui-kit, ", ""))), 1)

    def test_a_lock_with_other_packages_only_has_nothing_to_check(self):
        self.assertEqual(len(check.problems("packages:\n\n  argparse@3.0.4:\n    resolution: {integrity: x}\n")), 1)


class Broken(unittest.TestCase):
    def test_a_resolution_without_path_is_reported(self):
        for name in ("hub.yaml", "tasks.yaml", "rules-ui-only.yaml"):
            with self.subTest(lock=name):
                text = lock(name).replace("path: ui-kit, ", "")
                found = check.problems(text)
                self.assertEqual(len(found), 1, found)
                self.assertIn("appkit-ui", found[0])
                self.assertIn("lost `path: ui-kit`", found[0])

    def test_the_web_package_is_checked_as_well(self):
        found = check.problems(lock("tasks.yaml").replace("path: web-kit, ", ""))
        self.assertEqual([f.split(":")[0] for f in found], ["appkit-web"])

    def test_a_path_of_another_folder_is_reported(self):
        self.assertEqual(len(check.problems(lock("tasks.yaml").replace("path: web-kit,", "path: ui-kit,"))), 1)

    def test_every_entry_of_a_package_must_carry_the_path(self):
        # pnpm lists a package once per peer set; one entry rewritten is enough to break a fresh install
        extra = f"  appkit-ui@{TAR}#path:ui-kit(svelte@5.0.0):\n    resolution: {{tarball: {TAR}}}\n    version: 0.0.0\n\n"
        text = lock("rules-ui-only.yaml").replace("snapshots:", extra + "snapshots:")
        found = check.problems(text)
        self.assertEqual(len(found), 1, found)

    def test_a_dependency_without_a_package_entry_is_reported(self):
        head = lock("rules-ui-only.yaml").split("packages:")[0]
        found = check.problems(head)
        self.assertEqual(len(found), 1)
        self.assertIn("no package entry", found[0])

    def test_a_key_that_lost_its_path_is_reported(self):
        text = lock("rules-ui-only.yaml").replace(f"appkit-ui@{TAR}#path:ui-kit:\n", f"appkit-ui@{TAR}:\n")
        found = check.problems(text)
        self.assertTrue(found and "lost `path:ui-kit`" in found[0], found)

    def test_a_required_package_missing_from_the_lock_is_reported(self):
        self.assertEqual(check.problems(lock("rules-ui-only.yaml"), ("appkit-ui",)), [])
        found = check.problems(lock("rules-ui-only.yaml"), ("appkit-ui", "appkit-web"))
        self.assertEqual(len(found), 1)
        self.assertIn("appkit-web: required", found[0])


class Cli(unittest.TestCase):
    def run_main(self, *argv: str) -> tuple[int, str]:
        out = io.StringIO()
        with unittest.mock.patch("sys.stdout", out), unittest.mock.patch("sys.stderr", io.StringIO()):
            code = check.main(list(argv))
        return code, out.getvalue()

    def test_exit_codes(self):
        self.assertEqual(self.run_main("--lock", str(LOCKS / "hub.yaml"))[0], 0)
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp, "pnpm-lock.yaml")
            bad.write_text(lock("hub.yaml").replace("path: web-kit, ", ""), encoding="utf-8")
            code, out = self.run_main("--lock", str(bad))
            self.assertEqual(code, 1)
            self.assertIn("appkit-web", out)
            self.assertEqual(self.run_main("--lock", str(Path(tmp, "none.yaml")))[0], 2)

    def test_require_is_read_from_the_command_line(self):
        code, out = self.run_main("--lock", str(LOCKS / "rules-ui-only.yaml"), "--require", "appkit-ui,appkit-web")
        self.assertEqual(code, 1)
        self.assertIn("appkit-web", out)


class Action(unittest.TestCase):
    def test_the_action_runs_the_check_of_the_kit_on_the_lock_input(self):
        text = (KIT / "pnpm-resolution" / "action.yml").read_text(encoding="utf-8")
        self.assertIn("check_pnpm_resolution.py", text)
        self.assertIn("--lock $env:LOCK", text)
        self.assertIn("default: ui/pnpm-lock.yaml", text)
        # an empty value must stay one argument (older PowerShell drops an empty argument, argparse then fails)
        self.assertIn("--require=$env:REQUIRE", text)


if __name__ == "__main__":
    unittest.main()
