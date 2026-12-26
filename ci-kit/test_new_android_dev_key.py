"""new-android-dev-key.ps1 against stand-ins for gh and keytool: no key is made, nothing leaves the machine.

The script runs with a PATH that holds the stand-ins, pwsh and the system only, so the real gh and keytool cannot be
reached; the run checks that first. The variable that marks a Claude session and JAVA_HOME are not handed on.
"""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("new-android-dev-key.ps1")
PWSH = shutil.which("pwsh")
FINGERPRINT = "ab" * 32
PASSWORD = "stand-in password 1"

# Logged with .NET, not Add-Content: -WhatIf of the script reaches into the stand-ins.
GH = r"""
$line = 'gh ' + ($args -join ' ')
$piped = @($input)
[IO.File]::AppendAllText($env:STUB_LOG, "$line`n")
if ($env:STUB_FAIL -and $line -like "*$env:STUB_FAIL*") { exit 1 }
if ($line -like '*--jq .visibility*') { if ($line -like '*private*') { 'private' } else { 'public' } }
elseif ($line -like '*--jq .branch_policies*') { $env:STUB_BRANCHES -split ',' | Where-Object { $_ } }
if ($line -like 'gh secret set *') { [IO.File]::AppendAllText($env:STUB_SECRETS, "$($piped[0])`n") }
exit 0
"""

KEYTOOL = r"""
$line = 'keytool ' + ($args -join ' ')
[IO.File]::AppendAllText($env:STUB_LOG, "$line`n")
if ($env:STUB_FAIL -and $line -like "*$env:STUB_FAIL*") { exit 1 }
if ($line -like '*-genkeypair*') { [IO.File]::WriteAllText($args[[array]::IndexOf($args, '-keystore') + 1], 'stand-in') }
else { "  SHA256: " + (@('AB') * 32 -join ':') }
exit 0
"""


@unittest.skipUnless(PWSH and os.name == "nt", "the script is for a Windows terminal")
class NewKey(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        stubs = self.root / "stubs"
        stubs.mkdir()
        (stubs / "gh.ps1").write_text(GH, encoding="utf-8")
        (stubs / "keytool.ps1").write_text(KEYTOOL, encoding="utf-8")
        self.keys = self.root / "keys"
        self.log = self.root / "calls.log"
        self.secrets = self.root / "secrets.log"
        system = os.environ["SystemRoot"]
        keep = ("SystemRoot", "SystemDrive", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "PATHEXT")
        self.env = {name: os.environ[name] for name in keep if name in os.environ}
        self.env.update(
            PATH=os.pathsep.join([str(stubs), str(Path(PWSH).parent), str(Path(system) / "System32")]),
            STUB_LOG=str(self.log), STUB_SECRETS=str(self.secrets), STUB_BRANCHES="",
        )
        found = self.pwsh("(Get-Command gh).Source; (Get-Command keytool).Source").stdout.split()
        self.assertEqual([Path(p).parent for p in found], [stubs, stubs], "only the stand-ins are in reach")

    def pwsh(self, command, **env):
        return subprocess.run(
            [PWSH, "-NoProfile", "-NonInteractive", "-Command", command], cwd=self.root, env={**self.env, **env},
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120,
        )

    def script(self, arguments="", answers=(PASSWORD, PASSWORD), **env):
        queue = ",".join(f"'{a}'" for a in answers)
        command = (
            f"$global:answers = [Collections.Queue]::new(@({queue})); "
            "function global:Read-Host { param($Prompt, [switch]$AsSecureString) "
            "ConvertTo-SecureString $global:answers.Dequeue() -AsPlainText -Force }; "
            f"& '{SCRIPT}' -KeyDir '{self.keys}' -Confirm:$false {arguments}; exit $LASTEXITCODE"
        )
        done = self.pwsh(command, **env)
        self.assertNotIn(PASSWORD, done.stdout + done.stderr, "the password is never printed")
        return done

    def calls(self):
        return self.log.read_text(encoding="utf-8").splitlines() if self.log.exists() else []

    def writes(self):
        return [c for c in self.calls() if c.startswith(("gh secret", "gh variable", "gh api -X", "keytool -genkeypair"))]

    def test_two_repositories(self):
        done = self.script("-Repo o/one,o/two")
        self.assertEqual(done.returncode, 0, done.stderr)
        calls = self.calls()
        for name in ("o/one", "o/two"):
            self.assertIn(f"gh api -X PUT repos/{name}/environments/android-dev --input -", calls)
            self.assertIn(
                f"gh api -X POST repos/{name}/environments/android-dev/deployment-branch-policies -f name=main -f type=branch",
                calls,
            )
            self.assertIn(f"gh variable set ANDROID_DEV_CERT_SHA256 --env android-dev --repo {name} --body {FINGERPRINT}", calls)
            self.assertIn(f"gh secret set ANDROID_DEV_KEYSTORE_PASSWORD --env android-dev --repo {name}", calls)
        self.assertEqual(sum(c.startswith("keytool -genkeypair") for c in calls), 1, "one key for both")
        self.assertIn(PASSWORD, self.secrets.read_text(encoding="utf-8"), "the password went through stdin")
        self.assertNotIn(PASSWORD, self.log.read_text(encoding="utf-8"), "and never through a command line")
        self.assertEqual((self.root / "android-dev.cert.sha256").read_text(), FINGERPRINT + "\n")

    def test_what_if_changes_nothing(self):
        done = self.script("-Repo o/one -WhatIf")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("would create on o/one", done.stdout)
        self.assertEqual(self.writes(), [])
        self.assertFalse(self.keys.exists())

    def test_every_step_that_fails_ends_the_run(self):
        steps = (
            "--jq .visibility", "-genkeypair", "-list", "-X PUT", "--jq .branch_policies", "-X POST",
            "secret set ANDROID_DEV_KEYSTORE_BASE64", "secret set ANDROID_DEV_KEYSTORE_PASSWORD", "variable set",
        )
        for step in steps:
            with self.subTest(step):
                self.log.unlink(missing_ok=True)
                shutil.rmtree(self.keys, ignore_errors=True)
                done = self.script("-Repo o/one,o/two", STUB_FAIL=step)
                self.assertEqual(done.returncode, 2, done.stdout + done.stderr)
                self.assertIn(step, self.calls()[-1], "nothing runs after the step that failed")
                self.assertFalse((self.root / "android-dev.cert.sha256").exists())

    def test_after_a_failed_upload_the_same_key_is_taken(self):
        self.assertEqual(self.script("-Repo o/one", STUB_FAIL="variable set").returncode, 2)
        again = self.script("-Repo o/one")
        self.assertEqual(again.returncode, 2)
        self.assertIn("-UseExisting", again.stderr)
        self.log.unlink()
        done = self.script("-Repo o/one -UseExisting", answers=(PASSWORD,), STUB_BRANCHES="main")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse([c for c in self.calls() if "-genkeypair" in c or "-X POST" in c])

    def test_use_existing_without_a_key(self):
        self.assertEqual(self.script("-Repo o/one -UseExisting").returncode, 2)
        self.assertEqual(self.writes(), [])

    def test_another_branch_in_the_environment_stops_before_the_secrets(self):
        done = self.script("-Repo o/one", STUB_BRANCHES="main,feature")
        self.assertEqual(done.returncode, 2)
        self.assertFalse([c for c in self.calls() if c.startswith(("gh secret", "gh variable"))])

    def test_a_private_repository_is_skipped(self):
        done = self.script("-Repo o/private,o/one")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse([c for c in self.writes() if "o/private" in c])
        self.assertEqual(self.script("-Repo o/private").returncode, 2)

    def test_the_passwords_must_match_and_be_long(self):
        for answers in ((PASSWORD, "another password 22"), ("short", "short")):
            self.assertEqual(self.script("-Repo o/one", answers=answers).returncode, 2)
            self.assertEqual(self.writes(), [])

    def test_refused_in_a_claude_session_and_on_the_workstation(self):
        for env in ({"CLAUDECODE": "1"}, {"NVIM_MACHINE_ROLE": "Workstation"}):
            done = self.script("-Repo o/one", **env)
            self.assertEqual(done.returncode, 2)
            self.assertEqual(self.calls(), [])


if __name__ == "__main__":
    unittest.main()
