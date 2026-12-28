"""Tests of the release kit: stamping, the install scripts and publish.sh.

    python -m unittest discover -s release-kit -p "test_*.py" -v

The install scripts run against builds made here (a fake hub that writes its arguments to a file, a
fake setup that does the same), never against a download; publish.sh runs against a fake `gh` that
logs its calls. install.ps1 needs Windows (it asks for the Windows account); install.sh and
publish.sh need a POSIX shell (Git Bash on Windows).
"""

from __future__ import annotations

import hashlib
import http.server
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
import unittest
import unittest.mock
import zipfile
from pathlib import Path

# On Windows a child with no console of its own (the job steps of a self-hosted runner have none) makes every
# console program it starts open a console window of its own, and Windows Terminal shows that window and takes
# the focus. A hidden console (CREATE_NO_WINDOW) is inherited by the grandchildren, so none appears. Every
# subprocess of these tests gets it; elsewhere it is empty.
HIDDEN: dict[str, int] = {"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32" else {}

KIT = Path(__file__).resolve().parent
sys.path.insert(0, str(KIT))

import stamp  # noqa: E402
import version_json  # noqa: E402

# The install scripts download through the API when a token is set (a private repository); a
# token of the person who runs the tests must not turn the other tests into API calls.
for _name in ("GH_TOKEN", "GITHUB_TOKEN"):
    os.environ.pop(_name, None)

PS1 = KIT / "scripts" / "install.ps1"
SH = KIT / "scripts" / "install.sh"
PUBLISH = KIT / "publish.sh"
WINDOWS = os.name == "nt"


def elevated() -> bool:
    """Whether this session is elevated (Windows): only there does install.ps1 refuse without -AllowElevated."""
    if not WINDOWS:
        return False
    import ctypes

    return bool(ctypes.windll.shell32.IsUserAnAdmin())


def git_bash(name: str) -> str | None:
    """A POSIX shell; on Windows the one of Git (the `bash` on PATH may be the WSL launcher).

    Git/usr/bin, not Git/bin: the launcher in Git/bin puts its own folders before the PATH it is
    given, and the fake tools of the tests would never be found.
    """
    if WINDOWS:
        for base in (os.environ.get("ProgramFiles"), os.environ.get("ProgramW6432"), r"C:\Program Files"):
            if base:
                candidate = Path(base) / "Git" / "usr" / "bin" / f"{name}.exe"
                if candidate.is_file():
                    return str(candidate)
        return None
    return shutil.which(name)


SH_EXE = git_bash("sh")
BASH_EXE = git_bash("bash")


def posix_path_env(*dirs: Path) -> str:
    """A PATH that puts `dirs` first, as the shell of the system reads it (Git Bash: /c/...)."""
    if WINDOWS:
        posix = ["/" + d.as_posix().replace(":", "", 1) for d in dirs]
        return ":".join(posix + ["/usr/bin", "/bin", os.environ["PATH"]])
    return os.pathsep.join([str(d) for d in dirs] + [os.environ["PATH"]])


def fake_tool(folder: Path, name: str, text: str) -> None:
    folder.mkdir(exist_ok=True)
    tool = folder / name
    tool.write_text(text, encoding="utf-8", newline="\n")
    tool.chmod(0o755)


# curl as install.sh calls it: `-o FILE URL` (and `-w '%{http_code}'` for the API). Files are served
# by their name from $FIXTURES and every URL is logged; $FAKE_NEWEST is the answer of the API
# (200 with $FAKE_TAG, 404, or another code).
FAKE_CURL = r"""#!/bin/sh
out=""; write=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -w) write="$2"; shift 2 ;;
    -H) printf '%s\n' "$2" >> "$CURL_LOG.headers"; shift 2 ;;
    --proto|--proto-redir) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
printf '%s\n' "$url" >> "$CURL_LOG"
case "$url" in
  */releases/tags/*)
    # What the API says of a release: the files of the fixtures, each with an id (100, 101, ...).
    n=100
    {
      printf '{\n  "assets": [\n'
      for f in $(ls "$FIXTURES"); do
        printf '    {\n      "url": "https://api.github.com/repos/o/r/releases/assets/%s",\n      "id": %s,\n      "node_id": "N%s",\n      "name": "%s",\n      "size": 1\n    },\n' "$n" "$n" "$n" "$f"
        n=$((n + 1))
      done
      printf '    {}\n  ]\n}\n'
    } > "$out"
    exit 0 ;;
  */releases/assets/*)
    n=100
    for f in $(ls "$FIXTURES"); do
      [ "$n" = "${url##*/}" ] && { cp "$FIXTURES/$f" "$out"; exit 0; }
      n=$((n + 1))
    done
    exit 22 ;;
  */releases/latest)
    code="${FAKE_NEWEST:-404}"
    [ "$code" = 200 ] && printf '{"tag_name": "%s"}' "$FAKE_TAG" > "$out"
    printf '%s' "$code"
    exit 0 ;;
esac
name="${url##*/}"
[ -f "$FIXTURES/$name" ] || exit 22
cp "$FIXTURES/$name" "$out"
"""

FAKE_UNAME = """#!/bin/sh
case "$1" in -m) echo "${FAKE_MACHINE:-x86_64}" ;; *) echo "${FAKE_SYSTEM:-Linux}" ;; esac
"""
POWERSHELLS = [p for p in (shutil.which("pwsh"), shutil.which("powershell")) if p] if WINDOWS else []


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_sums(folder: Path, *files: Path) -> Path:
    sums = folder / "SHA256SUMS"
    sums.write_text("".join(f"{sha(f)}  {f.name}\n" for f in files), encoding="utf-8", newline="\n")
    return sums


def values(**over: str) -> dict[str, str]:
    base = {
        "repo": "Owner/app-repo",
        "channel": "latest",
        "app": "demo",
        "kind": "hub",
        "program": "demo-hub",
        "release_asset": "demo-hub-{version}-{triple}.zip",
        "rolling_asset": "demo-hub-windows-x86_64.exe",
    }
    base.update(over)
    return base


class FakeGitHub:
    """A local server that answers like the GitHub API of a private repository, redirect included.

    The release by tag lists the assets; an asset address answers 302 to a "storage" address (what the
    real API does, to another host) and only to the right token; the storage address answers the bytes
    and must never see the token. `requests` logs (path, Authorization header) of every request.
    Real HTTP, because the faked cmdlets of the other tests cannot show how a PowerShell treats a 302.
    """

    def __init__(self, token: str, repo: str, tag: str, files: dict[str, bytes], redirect: bool = True) -> None:
        self.requests: list[tuple[str, str | None]] = []
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args: object) -> None:
                pass

            def reply(self, code: int, body: bytes = b"", **headers: str) -> None:
                self.send_response(code)
                for key, value in headers.items():
                    self.send_header(key.replace("_", "-"), value)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self) -> None:  # noqa: N802
                auth = self.headers.get("Authorization")
                outer.requests.append((self.path, auth))
                if self.path == f"/repos/{repo}/releases/tags/{tag}":
                    assets = [{"name": name, "url": f"{outer.base}/assets/{name}"} for name in files]
                    self.reply(200, json.dumps({"tag_name": tag, "assets": assets}).encode(),
                               Content_Type="application/json")
                elif self.path.startswith("/assets/"):
                    name = self.path.rsplit("/", 1)[1]
                    if auth != f"Bearer {token}":
                        self.reply(401)
                    elif not redirect:
                        self.reply(200, files[name], Content_Type="application/octet-stream")
                    else:
                        self.reply(302, Location=f"{outer.base}/storage/{self.path.rsplit('/', 1)[1]}")
                elif self.path.startswith("/storage/"):
                    name = self.path.rsplit("/", 1)[1]
                    if name in files:
                        self.reply(200, files[name], Content_Type="application/octet-stream")
                    else:
                        self.reply(404)
                else:
                    self.reply(404)

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def stop(self) -> None:
        self.server.shutdown()
        self.server.server_close()


class ManifestsTest(unittest.TestCase):
    """The action manifests are YAML the runner can read. A ': ' in a plain description made `publish` of
    v0.19.0 unloadable on GitHub, and nothing here had parsed it. PyYAML is on the Linux runner of the CI
    (required there); elsewhere the test is skipped when it is missing."""

    def yaml(self):
        try:
            import yaml
        except ImportError:
            if os.environ.get("RUNNER_OS") == "Linux":
                self.fail("PyYAML is needed on the Linux runner to read the action manifests")
            self.skipTest("PyYAML is not installed")
        return yaml

    def test_every_action_manifest_parses(self) -> None:
        yaml = self.yaml()
        manifests = sorted(KIT.glob("*/action.yml"))
        self.assertGreaterEqual(len(manifests), 2)
        for path in manifests:
            with self.subTest(action=path.parent.name):
                doc = yaml.safe_load(path.read_text(encoding="utf-8"))
                self.assertIsInstance(doc, dict)
                self.assertEqual(doc["runs"]["using"], "composite")
                for name, spec in (doc.get("inputs") or {}).items():
                    self.assertIn("description", spec, f"input {name}")

    def test_every_input_a_manifest_reads_is_declared(self) -> None:
        import re
        yaml = self.yaml()
        for path in sorted(KIT.glob("*/action.yml")):
            with self.subTest(action=path.parent.name):
                text = path.read_text(encoding="utf-8")
                declared = set((yaml.safe_load(text).get("inputs") or {}).keys())
                # `${{ inputs.x }}`, and an `if:` reads `inputs.x` without the braces
                used = set(re.findall(r"\$\{\{\s*inputs\.([A-Za-z0-9_-]+)\s*\}\}", text))
                used |= set(re.findall(r"^\s*if:.*?\binputs\.([A-Za-z0-9_-]+)", text, re.M))
                self.assertEqual(used - declared, set(), "read but not declared")
                self.assertEqual(declared - used, set(), "declared but never read")


    def test_every_bash_step_has_a_git_bash_twin_for_windows(self) -> None:
        # On a self-hosted Windows runner `shell: bash` is the WSL launcher, which cannot read the runner's
        # Windows paths: the step runs there by the full path of Git Bash (8.3 form, the shell string is split
        # at spaces), and the bash one is skipped on Windows.
        yaml = self.yaml()
        for path in sorted(KIT.glob("*/action.yml")):
            with self.subTest(action=path.parent.name):
                steps = yaml.safe_load(path.read_text(encoding="utf-8"))["runs"]["steps"]
                bash = [s for s in steps if s.get("shell") == "bash"]
                git_bash = [s for s in steps if str(s.get("shell", "")).lower().startswith("c:\\progra~1\\git\\bin\\bash.exe")]
                self.assertTrue(bash, "a bash step for Linux and macOS")
                self.assertEqual(len(bash), len(git_bash), "one Git Bash twin per bash step")
                for s in bash:
                    self.assertEqual(s.get("if"), "runner.os != 'Windows'")
                for s in git_bash:
                    self.assertEqual(s.get("if"), "runner.os == 'Windows'")


class StampTest(unittest.TestCase):
    def test_ps1_gets_every_value_and_nothing_else_changes(self) -> None:
        source = PS1.read_text(encoding="utf-8")
        out = stamp.stamp(source, ".ps1", values(channel="v1.2.3"))
        self.assertIn("$StampRepo = 'Owner/app-repo'", out)
        self.assertIn("$StampChannel = 'v1.2.3'", out)
        self.assertIn("$StampKind = 'hub'", out)
        self.assertIn("$StampReleaseAsset = 'demo-hub-{version}-{triple}.zip'", out)
        changed = [(a, b) for a, b in zip(source.splitlines(), out.splitlines()) if a != b]
        self.assertEqual(len(changed), 7, changed)  # a companion is not named: its two lines stay
        self.assertEqual(len(source.splitlines()), len(out.splitlines()))

    def test_a_rolling_channel_needs_the_rolling_asset(self) -> None:
        for channel in ("latest", "nightly", "stable"):
            with self.subTest(channel=channel):
                out = stamp.stamp(PS1.read_text(encoding="utf-8"), ".ps1", values(channel=channel, release_asset=""))
                self.assertIn(f"$StampChannel = '{channel}'", out)
                with self.assertRaises(stamp.StampError):
                    stamp.stamp(PS1.read_text(encoding="utf-8"), ".ps1", values(channel=channel, rolling_asset=""))

    def test_sh_gets_every_value(self) -> None:
        out = stamp.stamp(SH.read_text(encoding="utf-8"), ".sh", values(kind="appimage", program="demo"))
        self.assertIn('STAMP_REPO="Owner/app-repo"', out)
        self.assertIn('STAMP_CHANNEL="latest"', out)
        self.assertIn('STAMP_KIND="appimage"', out)

    def test_the_companion_of_a_hub_goes_into_install_ps1_only(self) -> None:
        text = PS1.read_text(encoding="utf-8")
        out = stamp.stamp(text, ".ps1", values(rolling_companion="demo-app-windows-x86_64.exe",
                                               release_companion="demo-app-{version}-{triple}.exe"))
        self.assertIn("$StampRollingCompanion = 'demo-app-windows-x86_64.exe'", out)
        self.assertIn("$StampReleaseCompanion = 'demo-app-{version}-{triple}.exe'", out)
        for bad in (values(kind="nsis", rolling_companion="demo-app.exe"),
                    values(rolling_companion="dir/demo-app.exe"),
                    values(rolling_companion="demo app.exe"),
                    values(rolling_companion="Demo-Hub-windows-x86_64.exe")):  # one file on Windows
            with self.subTest(bad=bad), self.assertRaises(stamp.StampError):
                stamp.stamp(text, ".ps1", bad)
        with self.assertRaises(stamp.StampError):
            stamp.stamp(SH.read_text(encoding="utf-8"), ".sh", values(rolling_companion="demo-app"))

    def test_refuses_what_a_field_may_not_hold(self) -> None:
        text = PS1.read_text(encoding="utf-8")
        for bad in (
            values(repo="no-slash"),
            values(repo="a/b'; rm"),
            values(channel="main"),
            values(app="two words"),
            values(kind="msi"),
            values(program=""),
            values(rolling_asset=""),
            values(channel="v1.0.0", release_asset=""),
            values(rolling_asset="dir/file.exe"),
            values(release_asset="$(evil)"),
            values(rolling_asset="demo.exe\n"),
            values(repo="Owner/x\n"),
            values(channel="latest\n"),
        ):
            with self.subTest(bad=bad), self.assertRaises(stamp.StampError):
                stamp.stamp(text, ".ps1", bad)

    def test_a_setup_needs_no_program(self) -> None:
        out = stamp.stamp(PS1.read_text(encoding="utf-8"), ".ps1", values(kind="nsis", program=""))
        self.assertIn("$StampKind = 'nsis'", out)

    def test_kinds_per_script(self) -> None:
        with self.assertRaises(stamp.StampError):
            stamp.stamp(SH.read_text(encoding="utf-8"), ".sh", values(kind="nsis"))
        with self.assertRaises(stamp.StampError):
            stamp.stamp(PS1.read_text(encoding="utf-8"), ".ps1", values(kind="appimage"))

    def test_sh_stamps_a_macos_build_beside_the_linux_one(self) -> None:
        out = stamp.stamp(SH.read_text(encoding="utf-8"), ".sh", values(
            kind="appimage", program="demo", release_asset="demo_{version}_amd64.AppImage",
            macos_kind="app", macos_program="Demo.app", macos_release_asset="demo_{version}_aarch64.app.tar.gz",
            macos_rolling_asset="demo-macos-aarch64.app.tar.gz"))
        self.assertIn('STAMP_KIND="appimage"', out)
        self.assertIn('STAMP_MACOS_KIND="app"', out)
        self.assertIn('STAMP_MACOS_PROGRAM="Demo.app"', out)
        self.assertIn('STAMP_MACOS_RELEASE_ASSET="demo_{version}_aarch64.app.tar.gz"', out)
        self.assertIn('STAMP_MACOS_ROLLING_ASSET="demo-macos-aarch64.app.tar.gz"', out)

    def test_a_macos_app_alone_needs_no_unix_set(self) -> None:
        out = stamp.stamp(SH.read_text(encoding="utf-8"), ".sh", values(
            kind="", program="", release_asset="", rolling_asset="",
            macos_kind="app", macos_program="Demo.app", macos_release_asset="d.app.tar.gz",
            macos_rolling_asset="d.app.tar.gz"))
        self.assertIn('STAMP_KIND=""', out)
        self.assertIn('STAMP_MACOS_KIND="app"', out)

    def test_the_kind_app_alone_is_a_unix_kind_too(self) -> None:
        out = stamp.stamp(SH.read_text(encoding="utf-8"), ".sh", values(
            kind="app", program="Demo.app", rolling_asset="d.app.tar.gz"))
        self.assertIn('STAMP_KIND="app"', out)

    def test_refuses_a_wrong_macos_set(self) -> None:
        text = SH.read_text(encoding="utf-8")
        good = dict(macos_kind="app", macos_program="Demo.app", macos_release_asset="d.tar.gz",
                    macos_rolling_asset="d.tar.gz")
        for bad in (
            values(**{**good, "macos_kind": "hub"}),
            values(**{**good, "macos_program": "Demo"}),
            values(**{**good, "macos_program": ""}),
            values(**{**good, "macos_rolling_asset": ""}),
            values(**{**good, "macos_release_asset": "dir/d.tar.gz"}),
            values(macos_program="Demo.app"),  # a value without its kind
            values(kind="", rolling_asset=""),  # no build at all
            values(**{**good, "kind": "app", "program": "Demo.app"}),  # the same build twice
        ):
            with self.subTest(bad=bad), self.assertRaises(stamp.StampError):
                stamp.stamp(text, ".sh", bad)
        with self.assertRaises(stamp.StampError):  # install.ps1 has no macOS
            stamp.stamp(PS1.read_text(encoding="utf-8"), ".ps1", values(**good))

    def test_a_stamped_script_is_not_stamped_again(self) -> None:
        once = stamp.stamp(PS1.read_text(encoding="utf-8"), ".ps1", values())
        with self.assertRaises(stamp.StampError):
            stamp.stamp(once, ".ps1", values())

    def test_no_block_no_stamp(self) -> None:
        with self.assertRaises(stamp.StampError):
            stamp.stamp("echo hi\n", ".sh", values())

    def test_cli_writes_the_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "install.sh"
            code = stamp.main([
                str(SH), str(out), "--repo", "O/N", "--channel", "latest", "--app", "a",
                "--kind", "hub", "--program", "p", "--rolling-asset", "p.tar.gz",
            ])
            self.assertEqual(code, 0)
            self.assertIn('STAMP_ROLLING_ASSET="p.tar.gz"', out.read_text(encoding="utf-8"))
            self.assertEqual(stamp.main([str(SH), str(out), "--repo", "bad", "--channel", "latest",
                                         "--app", "a", "--kind", "hub", "--program", "p"]), 1)


# What gh says when GitHub holds no attestation for a file (no character that cmd or sh would take apart).
NO_ATTESTATION_404 = "Error: HTTP 404: Not Found, https://api.github.com/repos/Owner/demo/attestations/sha256:ab"

FAKE_GH_SH = """#!/bin/sh
printf '%s\n' "$*" > "$GH_ARGS"
printf '%s\n' "$FAKE_GH_SAY" >&2
exit "$FAKE_GH_EXIT"
"""

FAKE_HUB_SH = """#!/bin/sh
if [ "$1" = "--version" ]; then echo "fake-hub 1.0"; exit 0; fi
printf '%s\\n' "$*" > "$OUT"
"""


@unittest.skipUnless(SH_EXE, "no POSIX sh")
class InstallShTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.out = self.tmp / "out.txt"
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def run_sh(self, script: Path, *args: str, **env: str) -> subprocess.CompletedProcess[str]:
        # No real gh: a test that wants one passes INSTALL_GH (the fake below).
        full = dict(os.environ, OUT=self.out.as_posix(), INSTALL_GH="no-such-gh-for-the-tests")
        full.update(env)
        return subprocess.run([SH_EXE, script.as_posix(), *args], capture_output=True, text=True, env=full, **HIDDEN)

    def fake_gh(self) -> Path:
        gh = self.tmp / "fake-gh"
        gh.write_text(FAKE_GH_SH, encoding="utf-8", newline="\n")
        gh.chmod(0o755)
        return gh

    def attested(self, *extra: str, script: Path = SH, **env: str) -> subprocess.CompletedProcess[str]:
        archive = self.hub_archive()
        write_sums(self.tmp, archive)
        return self.run_sh(script, "--file", archive.as_posix(), "--kind", "hub", "--program", "demo-hub",
                           "--allow-root", "--repo", "Owner/demo", *extra, GH_ARGS=(self.tmp / "gh-args").as_posix(),
                           **env)

    def test_without_gh_the_attestation_is_noted_and_the_install_goes_on(self) -> None:
        res = self.attested()
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("attestation not checked: the GitHub CLI (gh) is not installed", res.stdout)
        self.assertTrue(self.out.exists())

    def test_require_attestation_without_gh_installs_nothing(self) -> None:
        res = self.attested("--require-attestation")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("--require-attestation was given", res.stderr)
        self.assertFalse(self.out.exists())

    def test_a_verified_attestation_names_the_workflow_of_the_channel(self) -> None:
        res = self.attested("--rolling", INSTALL_GH=self.fake_gh().as_posix(), FAKE_GH_EXIT="0", FAKE_GH_SAY="ok")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("attestation ok (Owner/demo)", res.stdout)
        said = (self.tmp / "gh-args").read_text()
        self.assertIn("attestation verify", said)
        self.assertIn("-R Owner/demo --signer-workflow Owner/demo/.github/workflows/rolling.yml", said)
        res = self.attested("--version", "v1.2.3", INSTALL_GH=self.fake_gh().as_posix(), FAKE_GH_EXIT="0",
                            FAKE_GH_SAY="ok")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("workflows/release.yml", (self.tmp / "gh-args").read_text())

    def test_a_build_without_attestation_is_noted_unless_required(self) -> None:
        env = dict(INSTALL_GH=self.fake_gh().as_posix(), FAKE_GH_EXIT="1",
                   FAKE_GH_SAY="Error: no attestations found for subject")
        res = self.attested(**env)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("attestation not checked: gh could not check it", res.stdout)
        self.out.unlink()
        res = self.attested("--require-attestation", **env)
        self.assertNotEqual(res.returncode, 0)
        self.assertFalse(self.out.exists())

    def test_the_copy_of_an_attested_release_refuses_a_file_without_attestation(self) -> None:
        script = self.stamped(attested="1", rolling_asset="demo-hub-linux-x86_64.tar.gz")
        gh = self.fake_gh().as_posix()
        for said in ("Error: no attestations found for subject", NO_ATTESTATION_404):
            with self.subTest(said=said):
                res = self.attested(script=script, INSTALL_GH=gh, FAKE_GH_EXIT="1", FAKE_GH_SAY=said)
                self.assertNotEqual(res.returncode, 0, res.stdout)
                self.assertIn("GitHub has no attestation for", res.stderr)
                self.assertFalse(self.out.exists())
        for said in ("Error: dial tcp: no such host", "To get started with GitHub CLI, please run: gh auth login",
                     "Error: HTTP 404: Not Found (https://api.github.com/repos/Owner/demo)"):
            with self.subTest(said=said):
                res = self.attested(script=script, INSTALL_GH=gh, FAKE_GH_EXIT="1", FAKE_GH_SAY=said)
                self.assertEqual(res.returncode, 0, res.stderr)
                self.out.unlink()
        res = self.attested(script=script)  # no gh at all
        self.assertEqual(res.returncode, 0, res.stderr)

    def test_no_network_is_not_a_failed_attestation(self) -> None:
        env = dict(INSTALL_GH=self.fake_gh().as_posix(), FAKE_GH_EXIT="1",
                   FAKE_GH_SAY="Error: dial tcp: lookup api.github.com: no such host")
        res = self.attested(**env)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("attestation not checked: gh could not check it (Error: dial tcp", res.stdout)
        self.out.unlink()
        res = self.attested("--require-attestation", **env)
        self.assertNotEqual(res.returncode, 0)
        self.assertFalse(self.out.exists())

    def test_an_attestation_that_does_not_verify_installs_nothing(self) -> None:
        res = self.attested(INSTALL_GH=self.fake_gh().as_posix(), FAKE_GH_EXIT="1",
                            FAKE_GH_SAY="Error: verifying with issuer: certificate identity mismatch")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("does not verify: nothing was installed", res.stderr)
        self.assertIn("identity mismatch", res.stderr, "gh's own words are shown")
        self.assertFalse(self.out.exists())

    def hub_archive(self, entries: dict[str, str] | None = None) -> Path:
        archive = self.tmp / "demo-hub.tar.gz"
        with tarfile.open(archive, "w:gz") as tar:
            for name, text in (entries or {"demo-hub": FAKE_HUB_SH}).items():
                data = text.encode()
                info = tarfile.TarInfo(name)
                info.size = len(data)
                info.mode = 0o755
                tar.addfile(info, io.BytesIO(data))
        return archive

    def test_hub_archive_runs_install_with_the_arguments(self) -> None:
        archive = self.hub_archive()
        write_sums(self.tmp, archive)
        res = self.run_sh(SH, "--file", archive.as_posix(), "--kind", "hub", "--program", "demo-hub",
                          "--allow-root", "--", "--autostart")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("checksum ok", res.stdout)
        self.assertEqual(self.out.read_text().strip(), "install --autostart")

    def test_a_wrong_checksum_installs_nothing(self) -> None:
        archive = self.hub_archive()
        res = self.run_sh(SH, "--file", archive.as_posix(), "--sha256", "0" * 64, "--kind", "hub",
                          "--program", "demo-hub", "--allow-root")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("does not match", res.stderr)
        self.assertFalse(self.out.exists())

    def test_a_file_not_in_the_sums_installs_nothing(self) -> None:
        archive = self.hub_archive()
        other = self.tmp / "other.txt"
        other.write_text("x")
        write_sums(self.tmp, other)
        res = self.run_sh(SH, "--file", archive.as_posix(), "--kind", "hub", "--program", "demo-hub",
                          "--allow-root")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("is not listed", res.stderr)
        self.assertFalse(self.out.exists())

    def test_a_path_out_of_the_archive_is_refused(self) -> None:
        archive = self.hub_archive({"demo-hub": FAKE_HUB_SH, "../evil": "x"})
        write_sums(self.tmp, archive)
        res = self.run_sh(SH, "--file", archive.as_posix(), "--kind", "hub", "--program", "demo-hub",
                          "--allow-root")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("leaves its folder", res.stderr)
        self.assertFalse(self.out.exists())

    def test_a_bare_file_name_runs_that_file_not_one_on_the_path(self) -> None:
        # An old program of the same name on the PATH must not be what runs after the new one was checked.
        program = self.tmp / "demo-hub"
        program.write_text(FAKE_HUB_SH, encoding="utf-8", newline="\n")
        write_sums(self.tmp, program)
        old = self.tmp / "old"
        fake_tool(old, "demo-hub", '#!/bin/sh\nprintf "OLD %s\\n" "$*" > "$OUT"\n')
        res = subprocess.run(
            [SH_EXE, SH.as_posix(), "--file", "demo-hub", "--kind", "hub", "--program", "demo-hub", "--allow-root"],
            capture_output=True, text=True, cwd=self.tmp,
            env=dict(os.environ, OUT=self.out.as_posix(), PATH=posix_path_env(old)), **HIDDEN,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(self.out.read_text().strip(), "install")

    def download(self, script: Path, *args: str, **env: str) -> subprocess.CompletedProcess[str]:
        tools = self.tmp / "tools"
        fake_tool(tools, "curl", FAKE_CURL)
        fake_tool(tools, "uname", FAKE_UNAME)
        # MSYS=noglob: started from Windows, the MSYS runtime globs its command line ({version} -> version).
        full = dict(os.environ, OUT=self.out.as_posix(), PATH=posix_path_env(tools), MSYS="noglob",
                    FIXTURES=(self.tmp / "fixtures").as_posix(), CURL_LOG=(self.tmp / "curl.log").as_posix())
        full.update(env)
        return subprocess.run([SH_EXE, script.as_posix(), "--allow-root", *args], capture_output=True, text=True, env=full, **HIDDEN)

    def fixtures(self, name: str) -> None:
        folder = self.tmp / "fixtures"
        folder.mkdir()
        archive = self.hub_archive()
        archive.rename(folder / name)
        write_sums(folder, folder / name)

    def urls(self) -> list[str]:
        log = self.tmp / "curl.log"
        return log.read_text().splitlines() if log.exists() else []

    def stamped(self, **over: str) -> Path:
        script = self.tmp / "install.sh"
        script.write_text(stamp.stamp(SH.read_text(encoding="utf-8"), ".sh", values(**over)), encoding="utf-8", newline="\n")
        return script

    def test_the_stamped_release_downloads_its_own_version(self) -> None:
        self.fixtures("demo-hub-1.2.3-x86_64-unknown-linux-gnu.tar.gz")
        script = self.stamped(channel="v1.2.3", release_asset="demo-hub-{version}-{triple}.tar.gz")
        res = self.download(script)
        self.assertEqual(res.returncode, 0, res.stderr)
        base = "https://github.com/Owner/app-repo/releases/download/v1.2.3/"
        self.assertEqual(self.urls(), [base + "demo-hub-1.2.3-x86_64-unknown-linux-gnu.tar.gz", base + "SHA256SUMS"])
        self.assertEqual(self.out.read_text().strip(), "install")

    def test_a_token_downloads_through_the_api(self) -> None:
        # A private repository answers the public address with 404: with a token the files come
        # through the API (the release by tag, then each asset by id), the token in the header.
        self.fixtures("demo-hub-1.2.3-x86_64-unknown-linux-gnu.tar.gz")
        script = self.stamped(channel="v1.2.3", release_asset="demo-hub-{version}-{triple}.tar.gz")
        res = self.download(script, GH_TOKEN="secret-token")
        self.assertEqual(res.returncode, 0, res.stderr)
        api = "https://api.github.com/repos/Owner/app-repo/releases/"
        urls = self.urls()
        self.assertEqual(len(urls), 4, urls)
        self.assertTrue(all(u.startswith(api) for u in urls), urls)
        self.assertEqual([urls[0], urls[2]], [api + "tags/v1.2.3"] * 2)
        self.assertIn("Authorization: Bearer secret-token", (self.tmp / "curl.log.headers").read_text())
        self.assertEqual(self.out.read_text().strip(), "install")

    def test_without_a_token_the_header_is_never_sent(self) -> None:
        self.fixtures("demo-hub-1.2.3-x86_64-unknown-linux-gnu.tar.gz")
        script = self.stamped(channel="v1.2.3", release_asset="demo-hub-{version}-{triple}.tar.gz")
        res = self.download(script)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertFalse((self.tmp / "curl.log.headers").exists())

    def test_the_stamped_rolling_copy_downloads_latest(self) -> None:
        self.fixtures("demo-hub-linux-x86_64.tar.gz")
        res = self.download(self.stamped(rolling_asset="demo-hub-linux-x86_64.tar.gz"))
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(self.urls()[0], "https://github.com/Owner/app-repo/releases/download/latest/demo-hub-linux-x86_64.tar.gz")

    def test_the_stamped_nightly_and_stable_copies_download_their_own_channel(self) -> None:
        self.fixtures("demo-hub-linux-x86_64.tar.gz")
        for channel in ("nightly", "stable"):
            with self.subTest(channel=channel):
                res = self.download(self.stamped(channel=channel, rolling_asset="demo-hub-linux-x86_64.tar.gz"))
                self.assertEqual(res.returncode, 0, res.stderr)
                self.assertIn(
                    f"https://github.com/Owner/app-repo/releases/download/{channel}/demo-hub-linux-x86_64.tar.gz",
                    self.urls(),
                )

    def test_a_rolling_build_without_the_package_of_this_system_says_so(self) -> None:
        self.fixtures("demo-hub-x86_64-unknown-linux-gnu.tar.gz")
        script = self.stamped(rolling_asset="demo-hub-{triple}.tar.gz")
        res = self.download(script, FAKE_SYSTEM="Darwin", FAKE_MACHINE="arm64")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("has no package for this system", res.stderr)
        self.assertNotIn("GH_TOKEN", res.stderr)

    def test_the_rolling_build_of_linux_is_not_installed_on_a_mac(self) -> None:
        self.fixtures("demo-hub-linux-x86_64.tar.gz")
        res = self.download(self.stamped(rolling_asset="demo-hub-linux-x86_64.tar.gz"),
                            FAKE_SYSTEM="Darwin", FAKE_MACHINE="arm64")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("for Linux x86-64 only", res.stderr)
        self.assertEqual(self.urls(), [], "nothing is downloaded")

    def test_the_release_of_linux_is_not_installed_on_a_mac_either(self) -> None:
        # An AppImage has no system in its name: on a Mac it would download, pass its checksum and not run.
        self.fixtures("demo_1.2.3_amd64.AppImage")
        script = self.stamped(channel="v1.2.3", kind="appimage", program="demo",
                              release_asset="demo_{version}_amd64.AppImage")
        res = self.download(script, FAKE_SYSTEM="Darwin", FAKE_MACHINE="arm64")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("for Linux x86-64 only", res.stderr)
        self.assertEqual(self.urls(), [], "nothing is downloaded")

    def test_an_appimage_release_installs_on_linux(self) -> None:
        self.fixtures("demo_1.2.3_amd64.AppImage")
        bin_dir = self.tmp / "bin"
        script = self.stamped(channel="v1.2.3", kind="appimage", program="demo",
                              release_asset="demo_{version}_amd64.AppImage")
        res = self.download(script, XDG_BIN_HOME=bin_dir.as_posix())
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertTrue((bin_dir / "demo").is_file())

    def test_a_rolling_build_named_by_its_system(self) -> None:
        self.fixtures("demo-hub-aarch64-apple-darwin.tar.gz")
        res = self.download(self.stamped(rolling_asset="demo-hub-{triple}.tar.gz"),
                            FAKE_SYSTEM="Darwin", FAKE_MACHINE="arm64")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(self.urls()[0],
                         "https://github.com/Owner/app-repo/releases/download/latest/demo-hub-aarch64-apple-darwin.tar.gz")

    def test_no_channel_takes_the_newest_release(self) -> None:
        self.fixtures("demo-hub-9.9.9-x86_64-unknown-linux-gnu.tar.gz")
        res = self.download(SH, "--repo", "Owner/app-repo", "--kind", "hub", "--program", "demo-hub",
                            "--release-asset", "demo-hub-{version}-{triple}.tar.gz", FAKE_NEWEST="200", FAKE_TAG="v9.9.9")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("/download/v9.9.9/demo-hub-9.9.9-x86_64-unknown-linux-gnu.tar.gz", self.urls()[1])

    def test_no_release_at_all_takes_the_rolling_build(self) -> None:
        self.fixtures("demo-hub-linux-x86_64.tar.gz")
        res = self.download(SH, "--repo", "Owner/app-repo", "--kind", "hub", "--program", "demo-hub",
                            "--rolling-asset", "demo-hub-linux-x86_64.tar.gz", FAKE_NEWEST="404")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("/download/latest/demo-hub-linux-x86_64.tar.gz", self.urls()[1])

    def test_an_api_failure_is_not_the_rolling_build(self) -> None:
        self.fixtures("demo-hub-linux-x86_64.tar.gz")
        res = self.download(SH, "--repo", "Owner/app-repo", "--kind", "hub", "--program", "demo-hub",
                            "--rolling-asset", "demo-hub-linux-x86_64.tar.gz", FAKE_NEWEST="403")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("answered 403", res.stderr)
        self.assertEqual(len(self.urls()), 1, "nothing is downloaded")
        self.assertFalse(self.out.exists())

    def test_missing_sums_of_the_rolling_build_say_so(self) -> None:
        self.fixtures("demo-hub-linux-x86_64.tar.gz")
        (self.tmp / "fixtures" / "SHA256SUMS").unlink()
        res = self.download(self.stamped(rolling_asset="demo-hub-linux-x86_64.tar.gz"))
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("is missing: either a build is being published right now", res.stderr)
        self.assertIn("or its last publish failed", res.stderr)
        self.assertFalse(self.out.exists())

    def test_appimage_is_copied_and_made_executable(self) -> None:
        image = self.tmp / "demo.AppImage"
        image.write_bytes(b"\x7fELF fake image")
        write_sums(self.tmp, image)
        bin_dir = self.tmp / "bin"
        res = self.run_sh(SH, "--file", image.as_posix(), "--kind", "appimage", "--program", "demo",
                          "--allow-root", XDG_BIN_HOME=bin_dir.as_posix())
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual((bin_dir / "demo").read_bytes(), image.read_bytes())
        self.assertFalse((bin_dir / ".demo.new").exists())

    def app_archive(self, entries: dict[str, str] | None = None, name: str = "demo.app.tar.gz") -> Path:
        archive = self.tmp / name
        default = {"Demo.app/Contents/MacOS/demo": "binary", "Demo.app/Contents/Info.plist": "plist"}
        with tarfile.open(archive, "w:gz") as tar:
            for entry, text in (entries or default).items():
                data = text.encode()
                info = tarfile.TarInfo(entry)
                info.size = len(data)
                info.mode = 0o755
                tar.addfile(info, io.BytesIO(data))
        return archive

    def install_app(self, archive: Path, **env: str) -> subprocess.CompletedProcess[str]:
        write_sums(self.tmp, archive)
        tools = self.tmp / "tools"
        fake_tool(tools, "uname", FAKE_UNAME)
        full = dict(PATH=posix_path_env(tools), FAKE_SYSTEM="Darwin", FAKE_MACHINE="arm64",
                    APPLICATIONS_DIR=(self.tmp / "Applications").as_posix())
        full.update(env)
        return self.run_sh(SH, "--file", archive.as_posix(), "--kind", "app", "--program", "Demo.app",
                           "--allow-root", **full)

    def test_an_app_is_unpacked_into_the_applications_folder_of_the_user(self) -> None:
        res = self.install_app(self.app_archive())
        self.assertEqual(res.returncode, 0, res.stderr)
        app = self.tmp / "Applications" / "Demo.app"
        self.assertEqual((app / "Contents" / "MacOS" / "demo").read_text(), "binary")
        self.assertEqual(sorted(p.name for p in (self.tmp / "Applications").iterdir()), ["Demo.app"], "no staging left")

    def test_an_app_replaces_the_earlier_copy_whole(self) -> None:
        old = self.tmp / "Applications" / "Demo.app" / "Contents"
        old.mkdir(parents=True)
        (old / "stale-file").write_text("old")
        res = self.install_app(self.app_archive())
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertFalse((old / "stale-file").exists(), "nothing of the old copy stays")
        self.assertTrue((old / "Info.plist").exists())
        self.assertEqual(sorted(p.name for p in (self.tmp / "Applications").iterdir()), ["Demo.app"])

    def test_an_app_with_a_wrong_checksum_touches_nothing(self) -> None:
        old = self.tmp / "Applications" / "Demo.app" / "Contents"
        old.mkdir(parents=True)
        (old / "keep").write_text("old")
        archive = self.app_archive()
        tools = self.tmp / "tools"
        fake_tool(tools, "uname", FAKE_UNAME)
        res = self.run_sh(SH, "--file", archive.as_posix(), "--sha256", "0" * 64, "--kind", "app",
                          "--program", "Demo.app", "--allow-root", PATH=posix_path_env(tools), FAKE_SYSTEM="Darwin",
                          APPLICATIONS_DIR=(self.tmp / "Applications").as_posix())
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("does not match", res.stderr)
        self.assertTrue((old / "keep").exists())

    def test_an_app_archive_with_a_stranger_or_an_escaping_path_is_refused(self) -> None:
        for entries, words in (
            ({"Demo.app/Contents/x": "a", "other": "b"}, "besides Demo.app"),
            ({"Demo.app/Contents/x": "a", "../evil": "b"}, "leaves its folder"),
            ({"Demo.app/Contents/x": "a", "Demo.appx/y": "b"}, "besides Demo.app"),
            ({"Demo.app/readme": "a"}, "with a Contents folder"),
        ):
            with self.subTest(entries=list(entries)):
                res = self.install_app(self.app_archive(entries))
                self.assertNotEqual(res.returncode, 0)
                self.assertIn(words, res.stderr)
                self.assertFalse((self.tmp / "Applications" / "Demo.app").exists())

    def test_an_app_is_for_a_mac(self) -> None:
        res = self.install_app(self.app_archive(), FAKE_SYSTEM="Linux", FAKE_MACHINE="x86_64")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("not a Mac", res.stderr)

    def test_the_program_of_an_app_is_its_folder(self) -> None:
        archive = self.app_archive()
        write_sums(self.tmp, archive)
        tools = self.tmp / "tools"
        fake_tool(tools, "uname", FAKE_UNAME)
        res = self.run_sh(SH, "--file", archive.as_posix(), "--kind", "app", "--program", "Demo", "--allow-root",
                          PATH=posix_path_env(tools), FAKE_SYSTEM="Darwin")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("ending in .app", res.stderr)

    def both(self) -> Path:
        return self.stamped(kind="appimage", program="demo", release_asset="demo_{version}_amd64.AppImage",
                            rolling_asset="demo-linux-x86_64.AppImage", macos_kind="app", macos_program="Demo.app",
                            macos_release_asset="demo_{version}_aarch64.app.tar.gz",
                            macos_rolling_asset="demo-macos-aarch64.app.tar.gz")

    def test_a_mac_takes_the_macos_build_of_a_stamp_with_both(self) -> None:
        folder = self.tmp / "fixtures"
        folder.mkdir()
        archive = self.app_archive(name="demo-macos-aarch64.app.tar.gz")
        archive.rename(folder / archive.name)
        write_sums(folder, folder / archive.name)
        res = self.download(self.both(), FAKE_SYSTEM="Darwin", FAKE_MACHINE="arm64",
                            APPLICATIONS_DIR=(self.tmp / "Applications").as_posix())
        self.assertEqual(res.returncode, 0, res.stderr)
        base = "https://github.com/Owner/app-repo/releases/download/latest/"
        self.assertEqual(self.urls()[0], base + "demo-macos-aarch64.app.tar.gz")
        self.assertTrue((self.tmp / "Applications" / "Demo.app" / "Contents" / "Info.plist").exists())

    def test_linux_takes_the_appimage_of_a_stamp_with_both(self) -> None:
        self.fixtures("demo-linux-x86_64.AppImage")
        bin_dir = self.tmp / "bin"
        res = self.download(self.both(), XDG_BIN_HOME=bin_dir.as_posix())
        self.assertEqual(res.returncode, 0, res.stderr)
        base = "https://github.com/Owner/app-repo/releases/download/latest/"
        self.assertEqual(self.urls()[0], base + "demo-linux-x86_64.AppImage")
        self.assertTrue((bin_dir / "demo").is_file())

    def test_linux_of_a_stamp_with_a_macos_build_only_is_told_so(self) -> None:
        script = self.stamped(kind="", program="", release_asset="", rolling_asset="", macos_kind="app",
                              macos_program="Demo.app", macos_release_asset="d.tar.gz", macos_rolling_asset="d.tar.gz")
        res = self.download(script)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("no build for Linux", res.stderr)
        self.assertEqual(self.urls(), [])

    def test_an_intel_mac_gets_no_app(self) -> None:
        res = self.download(self.both(), FAKE_SYSTEM="Darwin", FAKE_MACHINE="x86_64")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("no build for Darwin on x86_64", res.stderr)
        self.assertEqual(self.urls(), [])

    def test_an_unstamped_copy_wants_its_kind(self) -> None:
        archive = self.hub_archive()
        write_sums(self.tmp, archive)
        res = self.run_sh(SH, "--file", archive.as_posix(), "--allow-root")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("not stamped", res.stderr)

    def test_a_stamped_copy_needs_no_options(self) -> None:
        stamped = self.tmp / "install.sh"
        stamped.write_text(stamp.stamp(SH.read_text(encoding="utf-8"), ".sh", values(
            program="demo-hub", rolling_asset="demo-hub.tar.gz")), encoding="utf-8", newline="\n")
        archive = self.hub_archive()
        write_sums(self.tmp, archive)
        res = self.run_sh(stamped, "--file", archive.as_posix(), "--allow-root")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(self.out.read_text().strip(), "install")


FAKE_GH_CMD = "@echo off\necho %*> \"%GH_ARGS%\"\necho %FAKE_GH_SAY% 1>&2\nexit /b %FAKE_GH_EXIT%\n"
FAKE_CMD = "@echo off\nif \"%~1\"==\"--version\" (echo fake-hub 1.0& exit /b 0)\necho %*> \"%OUT%\"\nexit /b %FAKE_EXIT%\n"


def flat(text: str) -> str:
    """A message as one line: pwsh colours its error record and wraps it at the width of the console, with "| "
    at the start of each further line."""
    text = re.sub(r"\x1b\[[0-9;]*m", "", text)
    text = re.sub(r"\s*\n\s*\|\s*", " ", text)
    return re.sub(r"\s+", " ", text)


def running_pids(said: str, exe: str) -> list[int]:
    """The pids install.ps1 names in "<exe> is running (pid 1, C:\\a.exe; pid 2, path not readable) and may lock".

    In the order Get-Process gives them, which is not the order of the test: on a runner another process of the same
    name runs too (a second Python), and its pid may come first (appkit CI, run 44914631335)."""
    found = re.search(re.escape(exe) + r" is running \((.*?)\) and may lock", said)
    if not found:
        return []
    return [int(pid) for pid in re.findall(r"(?:^|; )pid (\d+),", found.group(1))]


ENTRY_PS1 = KIT / "scripts" / "uninstall-entry.ps1"

# Drives uninstall-entry.ps1 in a throw-away key below HKCU\Software that it removes again: the entry of
# a demo install, what the check says of it and of a changed one, a second install elsewhere, a run of an
# entry's command, and a root outside HKCU. The answers come back as JSON.
ENTRY_DRIVER = r"""
param([string] $Kit, [string] $Root, [string] $Install, [string] $Elsewhere, [string] $Start, [string] $Desk)
$ErrorActionPreference = 'Stop'
. $Kit
$common = @{ RegistryRoot = $Root; Name = 'demo'; DisplayName = 'Demo'; Version = '1.2.3+abc1234'
    InstallDir = $Install; App = (Join-Path $Install 'demo.exe'); StartMenuDir = $Start; DesktopDir = $Desk }
$key = Get-UninstallEntryKey $Root 'demo'
try {
    $result = [ordered]@{}
    $result.said = @(Set-UninstallEntry @common)
    $entry = Get-ItemProperty -LiteralPath $key
    $result.command = [string]$entry.UninstallString
    $result.version = [string]$entry.DisplayVersion
    $result.size = [int]$entry.EstimatedSize
    $result.flags = @([int]$entry.NoModify, [int]$entry.NoRepair)
    $result.problems = @(Test-UninstallEntry @common)
    Set-ItemProperty -LiteralPath $key -Name UninstallString -Value '"powershell.exe" -File x.ps1'
    Set-ItemProperty -LiteralPath $key -Name DisplayVersion -Value '0.0.1'
    $result.changed = @(Test-UninstallEntry @common)
    $second = $common.Clone()
    $second.InstallDir = $Elsewhere
    $second.App = Join-Path $Elsewhere 'demo.exe'
    $result.moved = @(Set-UninstallEntry @second)
    $result.location = [string](Get-ItemProperty -LiteralPath $key).InstallLocation
    $result.own = Get-UninstallEntryCommand -App 'C:\x\demo.exe' -StartMenuDir ([Environment]::GetFolderPath('Programs')).TrimEnd('\') -DesktopDir ([Environment]::GetFolderPath('Desktop')).TrimEnd('\') -RegistryRoot 'HKCU:\Software'
    $run = Invoke-UninstallEntry -Command "`"$env:SystemRoot\System32\cmd.exe`" /c echo entry" -Temp $Install
    $result.run = @($run.Code, $run.Text.Trim())
    $result.notACommand = (Invoke-UninstallEntry -Command 'no quotes here' -Temp $Install).Code
    $hklm = $common.Clone()
    $hklm.RegistryRoot = 'HKLM:\Software\appkit-never'
    try { Set-UninstallEntry @hklm | Out-Null; $result.hklm = 'written' } catch { $result.hklm = "$_" }
    try { Get-UninstallEntryCommand -App 'C:\x\demo.exe' -StartMenuDir 'C:\menu\' -DesktopDir 'C:\d' -RegistryRoot $Root | Out-Null; $result.slash = 'taken' } catch { $result.slash = "$_" }
    $result | ConvertTo-Json -Depth 4 -Compress
}
finally {
    Remove-Item -LiteralPath $Root -Recurse -Force -ErrorAction SilentlyContinue
}
"""


@unittest.skipUnless(POWERSHELLS, "uninstall-entry.ps1 runs on Windows")
class UninstallEntryPs1Test(unittest.TestCase):
    def test_the_entry_is_written_checked_and_run_in_every_powershell(self) -> None:
        for shell in POWERSHELLS:
            with self.subTest(shell=shell):
                tmp = Path(tempfile.mkdtemp())
                self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
                install, other = tmp / "install", tmp / "other"
                (install / "bin").mkdir(parents=True)
                other.mkdir()
                # In a folder below the install: the size counts what lies below it too.
                (install / "bin" / "data").write_bytes(b"x" * 8192)
                driver = tmp / "driver.ps1"
                driver.write_text(ENTRY_DRIVER, encoding="utf-8-sig")
                root = f"HKCU:\\Software\\appkit-test-uninstall-entry-{os.getpid()}-{len(shell)}"
                start, desk = tmp / "menu", tmp / "desk"
                res = subprocess.run(
                    [shell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(driver),
                     "-Kit", str(ENTRY_PS1), "-Root", root, "-Install", str(install), "-Elsewhere", str(other),
                     "-Start", str(start), "-Desk", str(desk)],
                    capture_output=True, text=True, encoding="utf-8", errors="replace", **HIDDEN)
                self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
                got = json.loads(res.stdout.strip().splitlines()[-1])
                app = install / "demo.exe"
                self.assertEqual(
                    got["command"],
                    f'"{app}" --uninstall --start-menu-dir "{start}" --desktop-dir "{desk}" --registry-root "{root}"')
                self.assertEqual(got["version"], "1.2.3+abc1234")
                self.assertEqual(got["size"], 8)
                self.assertEqual(got["flags"], [1, 1])
                self.assertEqual(got["problems"], [])
                changed = " ".join(got["changed"])
                self.assertIn("names PowerShell, a shell or a script", changed)
                self.assertIn("DisplayVersion is '0.0.1'", changed)
                self.assertIn("the Settings > Apps entry was for the install in", " ".join(got["moved"]))
                self.assertEqual(got["location"], str(other))
                # The places of the user are not named: the command is the program and --uninstall alone.
                self.assertEqual(got["own"], '"C:\\x\\demo.exe" --uninstall')
                self.assertEqual(got["run"], [0, "entry --yes"])
                self.assertEqual(got["notACommand"], -1)
                self.assertIn("below HKCU", got["hklm"])
                self.assertIn("trailing backslash", got["slash"])
                # Nothing of the test stays in the registry.
                check = subprocess.run([shell, "-NoProfile", "-NonInteractive", "-Command",
                                        f"Test-Path -LiteralPath '{root}'"], capture_output=True, text=True, **HIDDEN)
                self.assertEqual(check.stdout.strip(), "False")


class RunningPidsTest(unittest.TestCase):
    # The message of appkit CI run 44914631335: the test's own Python (69824) came second.
    SAID = ("the setup failed with exit code 5: python.exe is running (pid 68876, C:\\Python314\\python.exe; "
            "pid 69824, C:\\Program Files (x86)\\Python\\python.exe) and may lock the files the setup replaces. "
            "Stop it (and whatever starts it again, such as a hub) and run this again")

    def test_every_pid_counts_not_only_the_first(self) -> None:
        self.assertEqual(running_pids(self.SAID, "python.exe"), [68876, 69824])
        # What the test asked before: the own pid right after the bracket. It fails on this message.
        self.assertNotIn("python.exe is running (pid 69824", self.SAID)

    def test_a_path_that_is_not_readable_and_no_message(self) -> None:
        said = "x.exe is running (pid 7, path not readable) and may lock the files"
        self.assertEqual(running_pids(said, "x.exe"), [7])
        self.assertEqual(running_pids("the setup failed with exit code 5", "x.exe"), [])
        self.assertEqual(running_pids(said, "y.exe"), [])


class EachShellTest(unittest.TestCase):
    def test_a_loop_body_that_raises_leaves_no_generator_exit_behind(self) -> None:
        # When the body of `for shell in self.each_shell()` raises, the generator is closed by Python with a
        # GeneratorExit at its `yield`, inside the subTest. That must end the generator, not count as an error of
        # the subTest and go on to the next shell ("generator ignored GeneratorExit", run 44914631335).
        class Probe(InstallPs1Test):
            __unittest_skip__ = False  # InstallPs1Test is skipped without Windows; this probe needs no shell

            def runTest(self) -> None:
                shells = self.each_shell()
                self.assertEqual(next(shells), "x/pwsh")
                shells.close()  # what Python does with the generator when the body raised

        result = unittest.TestResult()
        with unittest.mock.patch.object(sys.modules[__name__], "POWERSHELLS", ["x/pwsh", "x/powershell"]):
            Probe().run(result)
        self.assertEqual([text for _, text in result.errors + result.failures + result.skipped], [])
        self.assertEqual(result.testsRun, 1)
        self.assertTrue(result.wasSuccessful())


@unittest.skipUnless(POWERSHELLS, "install.ps1 runs on Windows")
class InstallPs1Test(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.out = self.tmp / "out.txt"
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def run_ps(self, shell: str, script: Path, args: str, fake_exit: str = "0", prelude: str = "",
               cwd: Path | None = None, allow_elevated: bool = True, after: str = "", silent: bool = True,
               **env: str) -> subprocess.CompletedProcess[str]:
        # No real gh: a test that wants one passes INSTALL_GH (the fake below). A setup runs silently unless the test
        # asks for the wizard (silent=False, with FAKE_START in front): a wizard waits for a person, and a console setup
        # started as a person would start it opens a window of its own. GITHUB_ACTIONS is taken away either way, so a
        # test sees the same on a runner as on a desk.
        full = dict(os.environ, OUT=str(self.out), FAKE_EXIT=fake_exit, INSTALL_GH="no-such-gh-for-the-tests")
        full.pop("GITHUB_ACTIONS", None)
        full.pop("INSTALL_SILENT", None)
        full.pop("CLAUDECODE", None)  # the tests may run in a Claude session; the refusal has its own test
        if silent:
            full["INSTALL_SILENT"] = "1"
        full.update(env)
        command = f"{prelude}& '{script}' {args}" + (" -AllowElevated" if allow_elevated else "") + after
        # errors="replace": a PowerShell on a German system writes its messages in the OEM code page, and a
        # test that only wants the exit code must not die on an umlaut before it can say what failed.
        return subprocess.run([shell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                               "-Command", command], capture_output=True, text=True, encoding="utf-8",
                              errors="replace", env=full, cwd=cwd, **HIDDEN)

    def fake(self, name: str) -> Path:
        path = self.tmp / name
        path.write_bytes(FAKE_CMD.encode())
        return path

    def attested(self, shell: str, extra: str = "", after: str = "", script: Path = PS1,
                 **env: str) -> subprocess.CompletedProcess[str]:
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        gh = self.tmp / "fake-gh.cmd"
        gh.write_bytes(FAKE_GH_CMD.encode())
        full = dict(GH_ARGS=str(self.tmp / "gh-args"), FAKE_GH_EXIT="0", FAKE_GH_SAY="ok")
        full.update(env)
        if full.pop("WITH_GH", "1") == "1":
            full["INSTALL_GH"] = str(gh)
        return self.run_ps(shell, script, f"-File '{setup}' -Kind nsis -Repo Owner/demo {extra}", after=after, **full)

    def test_attestation_noted_required_verified_and_refused(self) -> None:
        for shell in self.each_shell():
            res = self.attested(shell, WITH_GH="0")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("attestation not checked: the GitHub CLI (gh) is not installed", res.stdout)
            self.assertEqual(self.out_text(), "/S")
            self.out.unlink()

            res = self.attested(shell, "-RequireAttestation", WITH_GH="0")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("-RequireAttestation was given", res.stdout + res.stderr)
            self.assertEqual(self.out_text(), "")

            res = self.attested(shell, "-Rolling")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("attestation ok (Owner/demo)", res.stdout)
            said = (self.tmp / "gh-args").read_text()
            self.assertIn("-R Owner/demo --signer-workflow Owner/demo/.github/workflows/rolling.yml", said)
            self.out.unlink()

            res = self.attested(shell, FAKE_GH_EXIT="1", FAKE_GH_SAY="Error: no attestations found for subject")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("attestation not checked: gh could not check it", res.stdout)
            self.out.unlink()

            res = self.attested(shell, FAKE_GH_EXIT="1", FAKE_GH_SAY="Error: dial tcp: no such host")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("gh could not check it (Error: dial tcp", res.stdout)
            self.out.unlink()

            res = self.attested(shell, FAKE_GH_EXIT="1", FAKE_GH_SAY="Error: certificate identity mismatch")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("does not verify", res.stdout + res.stderr)
            self.assertIn("identity mismatch", res.stdout + res.stderr)
            self.assertEqual(self.out_text(), "")

    def test_the_copy_of_an_attested_release_refuses_a_file_without_attestation(self) -> None:
        script = self.tmp / "stamped.ps1"
        script.write_bytes(stamp.stamp(PS1.read_bytes().decode("utf-8"), ".ps1", values(
            attested="1", kind="nsis", program="", repo="Owner/demo")).encode("utf-8"))
        for shell in self.each_shell():
            for said in ("Error: no attestations found for subject", NO_ATTESTATION_404):
                res = self.attested(shell, script=script, FAKE_GH_EXIT="1", FAKE_GH_SAY=said)
                self.assertNotEqual(res.returncode, 0, res.stdout + res.stderr)
                self.assertIn("GitHub has no attestation for", res.stdout + res.stderr)
                self.assertEqual(self.out_text(), "")
            res = self.attested(shell, script=script, FAKE_GH_EXIT="1", FAKE_GH_SAY="Error: dial tcp: no such host")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(self.out_text(), "/S")
            self.out.unlink()

    def test_a_noted_attestation_leaves_no_failed_exit_code_behind(self) -> None:
        # The powershell shell of GitHub Actions ends each step with `exit $LASTEXITCODE`: gh's 1 from a check that
        # was only noted turned a good install into a red step (docmap-desktop, publish, 2026-11-14).
        for shell in self.each_shell():
            res = self.attested(shell, after="; exit $LASTEXITCODE", FAKE_GH_EXIT="1",
                                FAKE_GH_SAY="Error: no attestations found for subject")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("attestation not checked: gh could not check it", res.stdout)
            self.assertEqual(self.out_text(), "/S")

    def out_text(self) -> str:
        return self.out.read_text().strip() if self.out.exists() else ""

    def each_shell(self):
        for shell in POWERSHELLS:
            if self.out.exists():
                self.out.unlink()
            with self.subTest(shell=Path(shell).name):
                try:
                    yield shell
                except GeneratorExit:
                    # The loop body raised (or broke off) outside this generator; the test reports that failure
                    # itself. Without the return, the subTest takes the GeneratorExit as an error of its own, the
                    # loop goes on to the next shell and Python ends with "generator ignored GeneratorExit".
                    return

    def test_hub_zip_runs_install_with_the_arguments(self) -> None:
        program = self.fake("demo-hub.cmd")
        archive = self.tmp / "demo-hub.zip"
        with zipfile.ZipFile(archive, "w") as zf:
            zf.write(program, "demo-hub.cmd")
        program.unlink()
        write_sums(self.tmp, archive)
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{archive}' -Kind hub -Program demo-hub.cmd -InstallArgs '--autostart'")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("checksum ok", res.stdout)
            self.assertEqual(self.out_text(), "install --autostart")

    def test_bare_hub_program(self) -> None:
        program = self.fake("demo-hub.cmd")
        write_sums(self.tmp, program)
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{program}' -Kind hub -Program demo-hub.cmd")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(self.out_text(), "install")

    SILENT_FLAGS = (("nsis", "/S"), ("inno", "/VERYSILENT /SUPPRESSMSGBOXES /CURRENTUSER /NORESTART"))

    def test_nsis_and_inno_run_silently_where_nobody_answers_a_wizard(self) -> None:
        # The switch, the variable of a build machine, and any GitHub Actions job (self-hosted runners too).
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        for how, extra, env in (("switch", " -Silent", {}), ("variable", "", {"INSTALL_SILENT": "1"}),
                                ("actions", "", {"GITHUB_ACTIONS": "true"})):
            for kind, flags in self.SILENT_FLAGS:
                for shell in self.each_shell():
                    with self.subTest(how=how, kind=kind, shell=shell):
                        if self.out.exists():
                            self.out.unlink()
                        res = self.run_ps(shell, PS1, f"-File '{setup}' -Kind {kind}{extra}", silent=False, **env)
                        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
                        self.assertEqual(self.out_text(), flags)
                        self.assertIn("running the setup silently", res.stdout)

    # Start-Process as a function: it wins over the cmdlet inside the script, starts nothing, and writes down how it
    # was called and the mark the file carries (Mark-of-the-Web, the Zone.Identifier stream).
    FAKE_START = (
        "function Start-Process { param($FilePath, $ArgumentList, [switch] $Wait, [switch] $PassThru, [switch] $NoNewWindow) "
        "$mark = Get-Content -LiteralPath $FilePath -Stream Zone.Identifier -ErrorAction SilentlyContinue; "
        "Set-Content -LiteralPath $env:START_LOG -Value @(('args=' + ($ArgumentList -join ' ')), "
        "('nonewwindow=' + $NoNewWindow), ('mark=' + ($mark -join '|'))); "
        "[pscustomobject]@{ ExitCode = 0 } }; "
    )

    def started(self) -> dict[str, str]:
        log = self.tmp / "start.log"
        if not log.exists():
            return {}
        lines = log.read_text(encoding="utf-8-sig").splitlines()
        return dict(line.split("=", 1) for line in lines if "=" in line)

    def test_a_person_gets_the_wizard_of_the_setup(self) -> None:
        # Without -Silent the setup starts as a double click starts it (no -NoNewWindow, so the shell checks the mark
        # and the signature first), without /S; Inno keeps /CURRENTUSER, so it still installs for this user.
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        for kind, flags in (("nsis", ""), ("inno", "/CURRENTUSER")):
            for shell in self.each_shell():
                with self.subTest(kind=kind, shell=shell):
                    res = self.run_ps(shell, PS1, f"-File '{setup}' -Kind {kind}", silent=False,
                                      prelude=self.FAKE_START, START_LOG=str(self.tmp / "start.log"))
                    self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
                    self.assertIn("answer its wizard", res.stdout)
                    started = self.started()
                    self.assertEqual(started.get("args"), flags)
                    self.assertEqual(started.get("nonewwindow"), "False")
                    self.assertEqual(self.out_text(), "", "the real setup did not run")

    def test_a_setup_turned_down_at_its_start_says_so(self) -> None:
        # SmartScreen's "Don't run" or a cancelled question for administrator rights: Start-Process fails as a whole.
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        refuse = ("function Start-Process { param($FilePath, $ArgumentList, [switch] $Wait, [switch] $PassThru, "
                  "[switch] $NoNewWindow) throw 'The operation was canceled by the user' }; ")
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{setup}' -Kind nsis", silent=False, prelude=refuse)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("install.ps1: the setup did not start (The operation was canceled by the user): nothing was "
                          "installed", flat(res.stdout + res.stderr))

    def test_more_arguments_go_to_the_wizard_too(self) -> None:
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{setup}' -Kind nsis -InstallArgs '/DIR=x y'", silent=False,
                              prelude=self.FAKE_START, START_LOG=str(self.tmp / "start.log"))
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(self.started().get("args"), '"/DIR=x y"')

    def test_the_environment_stands_for_allow_elevated(self) -> None:
        # `irm ... | iex` takes no parameters: on an elevated CI machine INSTALL_ALLOW_ELEVATED=1 says what
        # -AllowElevated says. In a session that is not elevated nothing is refused either way; the self-hosted
        # runner is elevated, and there this proves the variable (with the refusal below).
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{setup}' -Kind inno", allow_elevated=False,
                              INSTALL_ALLOW_ELEVATED="1")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(self.out_text(), "/VERYSILENT /SUPPRESSMSGBOXES /CURRENTUSER /NORESTART")

    def test_a_claude_session_is_refused_before_anything_runs(self) -> None:
        # The Claude app is a packaged app: an install from one of its sessions would land in its private store.
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{setup}' -Kind inno", CLAUDECODE="1")
            self.assertNotEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("not in a Claude session", res.stdout + res.stderr)
            self.assertEqual(self.out_text(), "", "nothing was installed")

    @unittest.skipUnless(elevated(), "the refusal is only seen in an elevated session")
    def test_an_elevated_session_is_refused_without_the_switch_or_the_variable(self) -> None:
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        # Only the exact value 1 counts: a variable that is merely set must not let it through.
        for value in ("", "true", "0"):
            for shell in self.each_shell():
                res = self.run_ps(shell, PS1, f"-File '{setup}' -Kind inno", allow_elevated=False,
                                  INSTALL_ALLOW_ELEVATED=value)
                self.assertNotEqual(res.returncode, 0, value)
                self.assertIn("do not run this elevated", res.stdout + res.stderr)
                self.assertEqual(self.out_text(), "", "nothing was installed")

    def test_a_failing_setup_fails(self) -> None:
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{setup}' -Kind nsis", fake_exit="3")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("exit code 3", res.stdout + res.stderr)

    def test_a_failing_setup_names_the_app_that_still_runs(self) -> None:
        # ai-desktop on 2026-11-18: started by its hub, it kept ai-desktop.exe locked, the silent Inno Setup
        # aborted with 5 and the script said only "exit code 5". The app here is this test's own Python: a
        # process of that name runs for sure, and no program has to be copied under another name for it.
        # A second Python of the test's own runs beside it, so the message always names more than one process and
        # the test never counts on which comes first (another Python on the runner came first: run 44914631335).
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        me = Path(sys.executable).stem
        other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(600)"],
                                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **HIDDEN)
        # Cleanups run last in, first out: kill, then wait, also when an assertion below failed.
        self.addCleanup(other.wait, 30)
        self.addCleanup(other.kill)
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{setup}' -Kind inno -App {me}", fake_exit="5")
            said = flat(res.stdout + res.stderr)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("exit code 5", said)
            pids = running_pids(said, f"{me}.exe")
            self.assertIn(os.getpid(), pids, said)
            self.assertIn(other.pid, pids, said)
            self.assertIn("run this again", said)

    def test_an_aborted_inno_setup_without_the_app_running_says_what_it_most_often_is(self) -> None:
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{setup}' -Kind inno -App no-such-app-for-the-tests", fake_exit="5")
            said = flat(res.stdout + res.stderr)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("exit code 5: the setup aborted, most often because a file it replaces is in use", said)
            # another code of another kind keeps the bare message
            res = self.run_ps(shell, PS1, f"-File '{setup}' -Kind nsis -App no-such-app-for-the-tests", fake_exit="5")
            said = flat(res.stdout + res.stderr)
            self.assertIn("the setup failed with exit code 5", said)
            self.assertNotIn("most often", said)

    def test_a_wrong_checksum_installs_nothing(self) -> None:
        setup = self.fake("demo-setup.cmd")
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{setup}' -Sha256 {'0' * 64} -Kind nsis")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("does not match", res.stdout + res.stderr)
            self.assertFalse(self.out.exists())

    def test_a_path_out_of_the_archive_is_refused(self) -> None:
        archive = self.tmp / "demo-hub.zip"
        with zipfile.ZipFile(archive, "w") as zf:
            zf.writestr("demo-hub.cmd", FAKE_CMD)
            zf.writestr("../evil.txt", "x")
        write_sums(self.tmp, archive)
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{archive}' -Kind hub -Program demo-hub.cmd")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("leaves its folder", res.stdout + res.stderr)
            self.assertFalse(self.out.exists())

    def test_a_path_with_a_space_out_of_the_archive_is_refused(self) -> None:
        archive = self.tmp / "demo-hub.zip"
        with zipfile.ZipFile(archive, "w") as zf:
            zf.writestr("demo-hub.cmd", FAKE_CMD)
            zf.writestr(".. /escaped.txt", "x")
        write_sums(self.tmp, archive)
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{archive}' -Kind hub -Program demo-hub.cmd")
            self.assertNotEqual(res.returncode, 0)
            self.assertFalse(self.out.exists())

    def test_a_bare_file_name_runs_that_file_not_one_on_the_path(self) -> None:
        self.fake("demo-hub.cmd")
        write_sums(self.tmp, self.tmp / "demo-hub.cmd")
        old = self.tmp / "old"
        old.mkdir()
        (old / "demo-hub.cmd").write_bytes(b"@echo off\necho OLD %*> \"%OUT%\"\n")
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, "-File demo-hub.cmd -Kind hub -Program demo-hub.cmd", cwd=self.tmp,
                              PATH=f"{old}{os.pathsep}{os.environ['PATH']}")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(self.out_text(), "install")

    # Invoke-WebRequest and Invoke-RestMethod as functions: they win over the cmdlets inside the
    # script. Files come from $env:FIXTURES by their name; every URL is logged; $env:FAKE_NEWEST is
    # the answer of the API (200 with $env:FAKE_TAG, or a status code the exception carries).
    FAKE_WEB = (
        "function Invoke-WebRequest { param($Uri, $OutFile, [switch] $UseBasicParsing) "
        "Add-Content -LiteralPath $env:WEB_LOG -Value $Uri; "
        "$src = Join-Path $env:FIXTURES ($Uri -split '/')[-1]; "
        "if (-not (Test-Path -LiteralPath $src)) { throw \"404 $Uri\" }; Copy-Item -LiteralPath $src -Destination $OutFile }; "
        "function Invoke-RestMethod { param($Uri, [switch] $UseBasicParsing) "
        "Add-Content -LiteralPath $env:WEB_LOG -Value $Uri; "
        "if ($env:FAKE_NEWEST -eq '200') { return [pscustomobject]@{ tag_name = $env:FAKE_TAG } }; "
        "$e = New-Object System.Exception ('status ' + $env:FAKE_NEWEST); "
        "$e | Add-Member -NotePropertyName Response -NotePropertyValue ([pscustomobject]@{ StatusCode = [int] $env:FAKE_NEWEST }); "
        "throw $e }; "
    )

    def download(self, shell: str, script: Path, args: str = "", **env: str) -> subprocess.CompletedProcess[str]:
        log = self.tmp / "web.log"
        if log.exists():
            log.unlink()
        return self.run_ps(shell, script, args, prelude=self.FAKE_WEB, FIXTURES=str(self.tmp / "fixtures"),
                           WEB_LOG=str(log), **env)

    def urls(self) -> list[str]:
        log = self.tmp / "web.log"
        return log.read_text().splitlines() if log.exists() else []

    def fixtures(self, name: str) -> None:
        folder = self.tmp / "fixtures"
        folder.mkdir(exist_ok=True)
        (folder / name).write_bytes(FAKE_CMD.encode())
        write_sums(folder, folder / name)

    def stamped(self, **over: str) -> Path:
        script = self.tmp / "install.ps1"
        script.write_text(stamp.stamp(PS1.read_text(encoding="utf-8"), ".ps1", values(**over)), encoding="utf-8")
        return script

    def test_a_download_carries_the_mark_of_the_web(self) -> None:
        # Marked as a browser marks it: zone 3 (internet) and where it came from, so SmartScreen and the signature
        # check see the setup as one from the browser. The mark is no part of the file: its checksum still matches.
        self.fixtures("demo-1.2.3-setup.cmd")
        script = self.stamped(channel="v1.2.3", kind="nsis", program="", release_asset="demo-{version}-setup.cmd")
        for shell in self.each_shell():
            with self.subTest(shell=shell):
                res = self.run_ps(shell, script, "", prelude=self.FAKE_WEB + self.FAKE_START, silent=False,
                                  FIXTURES=str(self.tmp / "fixtures"), WEB_LOG=str(self.tmp / "web.log"),
                                  START_LOG=str(self.tmp / "start.log"))
                self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
                self.assertIn("checksum ok", res.stdout)
                self.assertEqual(
                    self.started().get("mark"),
                    "[ZoneTransfer]|ZoneId=3|HostUrl=https://github.com/Owner/app-repo/releases/download/v1.2.3/"
                    "demo-1.2.3-setup.cmd")

    def test_a_file_you_have_keeps_the_mark_it_has(self) -> None:
        # -File marks nothing: a setup from the browser has its mark already, a build of your own has none.
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{setup}' -Kind nsis", silent=False,
                              prelude=self.FAKE_START, START_LOG=str(self.tmp / "start.log"))
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(self.started().get("mark"), "")

    def test_the_stamped_release_downloads_its_own_version(self) -> None:
        self.fixtures("demo-1.2.3-setup.cmd")
        script = self.stamped(channel="v1.2.3", kind="nsis", program="", release_asset="demo-{version}-setup.cmd")
        for shell in self.each_shell():
            res = self.download(shell, script)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            base = "https://github.com/Owner/app-repo/releases/download/v1.2.3/"
            self.assertEqual(self.urls(), [base + "demo-1.2.3-setup.cmd", base + "SHA256SUMS"])
            self.assertEqual(self.out_text(), "/S")

    # A hub that writes down what lies beside it when `install` runs.
    LOOKING_CMD = (
        "@echo off\nif \"%~1\"==\"--version\" (echo fake-hub 1.0& exit /b 0)\n"
        "if exist \"%~dp0demo-app.exe\" (echo %* with the companion> \"%OUT%\") else (echo %* alone> \"%OUT%\")\n"
    )

    def companion(self, listed: bool = True, zipped: bool = False, in_archive: bool = False) -> Path:
        folder = self.tmp / "fixtures"
        folder.mkdir()
        if zipped:
            program = folder / "demo-hub-1.2.3.zip"
            with zipfile.ZipFile(program, "w") as zf:
                zf.writestr("demo-hub.cmd", self.LOOKING_CMD)
                if in_archive:
                    zf.writestr("demo-app.exe", "another one")
        else:
            program = folder / "demo-hub.cmd"
            program.write_bytes(self.LOOKING_CMD.encode())
        app = folder / "demo-app.exe"
        app.write_bytes(b"the window")
        write_sums(folder, *([program, app] if listed else [program]))
        if zipped:
            return self.stamped(channel="v1.2.3", program="demo-hub.cmd", release_asset="demo-hub-{version}.zip",
                                release_companion="demo-app.exe")
        return self.stamped(program="demo-hub.cmd", rolling_asset="demo-hub.cmd", rolling_companion="demo-app.exe")

    def test_the_companion_lies_beside_the_program_when_install_runs(self) -> None:
        for zipped in (False, True):
            script = self.companion(zipped=zipped)
            for shell in self.each_shell():
                with self.subTest(zipped=zipped, shell=shell):
                    res = self.download(shell, script)
                    self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
                    self.assertEqual(self.out_text(), "install with the companion")
                    self.assertEqual([u.rsplit("/", 1)[1] for u in self.urls()][1:], ["SHA256SUMS", "demo-app.exe"])
            shutil.rmtree(self.tmp / "fixtures")

    def test_a_release_without_the_companion_is_installed_as_it_was(self) -> None:
        # The file is there, but SHA256SUMS does not list it: it is not even asked for.
        script = self.companion(listed=False)
        for shell in self.each_shell():
            res = self.download(shell, script)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("latest has no demo-app.exe: installing without it", flat(res.stdout))
            self.assertEqual(self.out_text(), "install alone")
            self.assertFalse([u for u in self.urls() if u.endswith("demo-app.exe")], self.urls())

    def test_a_companion_that_is_not_the_listed_one_installs_nothing(self) -> None:
        script = self.companion()
        (self.tmp / "fixtures" / "demo-app.exe").write_bytes(b"swapped")
        for shell in self.each_shell():
            res = self.download(shell, script)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("does not match", flat(res.stdout + res.stderr))
            self.assertEqual(self.out_text(), "")

    def test_a_companion_that_does_not_come_installs_nothing(self) -> None:
        script = self.companion()
        (self.tmp / "fixtures" / "demo-app.exe").unlink()
        for shell in self.each_shell():
            res = self.download(shell, script)
            self.assertNotEqual(res.returncode, 0)
            self.assertEqual(self.out_text(), "")

    def test_a_companion_the_archive_holds_as_well_installs_nothing(self) -> None:
        script = self.companion(zipped=True, in_archive=True)
        for shell in self.each_shell():
            res = self.download(shell, script)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("the archive holds demo-app.exe as well", flat(res.stdout + res.stderr))
            self.assertEqual(self.out_text(), "")

    def test_the_attestation_of_the_companion_is_checked_too(self) -> None:
        # A gh that knows the program and not the companion.
        script = self.companion()
        gh = self.tmp / "fake-gh.cmd"
        gh.write_bytes(b"@echo off\necho %3| findstr /C:demo-app.exe >nul && (echo Error: verification failed 1>&2& exit /b 1)\n"
                       b"exit /b 0\n")
        for shell in self.each_shell():
            res = self.download(shell, script, INSTALL_GH=str(gh))
            self.assertNotEqual(res.returncode, 0)
            said = flat(res.stdout + res.stderr)
            self.assertIn("attestation ok (Owner/app-repo)", said)
            self.assertIn("demo-app.exe does not verify", said)
            self.assertEqual(self.out_text(), "")

    def test_a_setup_takes_no_companion(self) -> None:
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{setup}' -Kind nsis -RollingCompanion demo-app.exe")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("a companion is for -Kind hub only", flat(res.stdout + res.stderr))
            self.assertEqual(self.out_text(), "")

    def test_a_token_follows_the_redirect_of_the_api_in_every_powershell(self) -> None:
        # A private repository: each asset comes through the API, which answers 302 to the storage
        # host. Windows PowerShell 5.1 throws for `-MaximumRedirection 0` without handing over the
        # response (found 2026-10-27, installing a private release with GH_TOKEN); PowerShell 7 does
        # not. The token goes to the API and never to the storage address.
        self.fixtures("demo-1.2.3-setup.cmd")
        folder = self.tmp / "fixtures"
        files = {p.name: p.read_bytes() for p in folder.iterdir()}
        server = FakeGitHub("secret-token", "Owner/app-repo", "v1.2.3", files)
        self.addCleanup(server.stop)
        script = self.stamped(channel="v1.2.3", kind="nsis", program="", release_asset="demo-{version}-setup.cmd")
        for shell in self.each_shell():
            server.requests.clear()
            res = self.run_ps(shell, script, f"-ApiUrl {server.base}", GH_TOKEN="secret-token")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(self.out_text(), "/S")
            storage = [auth for path, auth in server.requests if path.startswith("/storage/")]
            self.assertEqual(len(storage), 2, server.requests)  # the setup and SHA256SUMS
            self.assertEqual(storage, [None, None], "the token went to the storage address")
            api = [auth for path, auth in server.requests if not path.startswith("/storage/")]
            self.assertTrue(api and all(a == "Bearer secret-token" for a in api), server.requests)

    def test_a_token_reads_a_file_the_api_sends_without_a_redirect(self) -> None:
        self.fixtures("demo-1.2.3-setup.cmd")
        files = {p.name: p.read_bytes() for p in (self.tmp / "fixtures").iterdir()}
        server = FakeGitHub("secret-token", "Owner/app-repo", "v1.2.3", files, redirect=False)
        self.addCleanup(server.stop)
        script = self.stamped(channel="v1.2.3", kind="nsis", program="", release_asset="demo-{version}-setup.cmd")
        for shell in self.each_shell():
            server.requests.clear()
            res = self.run_ps(shell, script, f"-ApiUrl {server.base}", GH_TOKEN="secret-token")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(self.out_text(), "/S")
            self.assertFalse([p for p, _ in server.requests if p.startswith("/storage/")], server.requests)

    def test_a_wrong_token_installs_nothing(self) -> None:
        self.fixtures("demo-1.2.3-setup.cmd")
        files = {p.name: p.read_bytes() for p in (self.tmp / "fixtures").iterdir()}
        server = FakeGitHub("right-token", "Owner/app-repo", "v1.2.3", files)
        self.addCleanup(server.stop)
        script = self.stamped(channel="v1.2.3", kind="nsis", program="", release_asset="demo-{version}-setup.cmd")
        for shell in self.each_shell():
            res = self.run_ps(shell, script, f"-ApiUrl {server.base}", GH_TOKEN="wrong-token")
            self.assertNotEqual(res.returncode, 0)
            self.assertEqual(self.out_text(), "")

    def test_the_api_address_is_https_or_local(self) -> None:
        # The token goes there: never plain http to another host.
        for shell in self.each_shell():
            for bad in ("http://example.com", "ftp://127.0.0.1", "http://localhost.evil.test"):
                res = self.run_ps(shell, PS1, f"-Repo Owner/app-repo -Kind nsis -ApiUrl {bad}", GH_TOKEN="t")
                self.assertNotEqual(res.returncode, 0, bad)
                self.assertIn("-ApiUrl must be an https address", res.stdout + res.stderr, bad)

    def test_a_rolling_build_named_by_its_system(self) -> None:
        self.fixtures("demo-x86_64-pc-windows-msvc-setup.cmd")
        script = self.stamped(kind="nsis", program="", rolling_asset="demo-{triple}-setup.cmd")
        for shell in self.each_shell():
            res = self.download(shell, script)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("/download/latest/demo-x86_64-pc-windows-msvc-setup.cmd", self.urls()[0])

    def test_the_stamped_nightly_and_stable_copies_download_their_own_channel(self) -> None:
        self.fixtures("demo-setup.cmd")
        for channel in ("nightly", "stable"):
            script = self.stamped(channel=channel, kind="nsis", program="", rolling_asset="demo-setup.cmd")
            for shell in self.each_shell():
                with self.subTest(channel=channel, shell=shell):
                    res = self.download(shell, script)
                    self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
                    self.assertEqual(self.urls()[0], f"https://github.com/Owner/app-repo/releases/download/{channel}/demo-setup.cmd")

    def test_no_release_at_all_takes_the_rolling_build(self) -> None:
        self.fixtures("demo-setup.cmd")
        args = "-Repo Owner/app-repo -Kind nsis -RollingAsset demo-setup.cmd"
        for shell in self.each_shell():
            res = self.download(shell, PS1, args, FAKE_NEWEST="404")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("/download/latest/demo-setup.cmd", self.urls()[1])

    def test_an_api_failure_is_not_the_rolling_build(self) -> None:
        self.fixtures("demo-setup.cmd")
        args = "-Repo Owner/app-repo -Kind nsis -RollingAsset demo-setup.cmd"
        for shell in self.each_shell():
            res = self.download(shell, PS1, args, FAKE_NEWEST="403")
            self.assertNotEqual(res.returncode, 0)
            self.assertEqual(len(self.urls()), 1, "nothing is downloaded")
            self.assertFalse(self.out.exists())

    def test_no_channel_takes_the_newest_release(self) -> None:
        self.fixtures("demo-9.9.9-setup.cmd")
        args = "-Repo Owner/app-repo -Kind nsis -ReleaseAsset 'demo-{version}-setup.cmd'"
        for shell in self.each_shell():
            res = self.download(shell, PS1, args, FAKE_NEWEST="200", FAKE_TAG="v9.9.9")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("/download/v9.9.9/demo-9.9.9-setup.cmd", self.urls()[1])

    def test_an_unstamped_copy_wants_its_kind(self) -> None:
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        for shell in self.each_shell():
            res = self.run_ps(shell, PS1, f"-File '{setup}'")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("not stamped", res.stdout + res.stderr)

    def test_a_stamped_copy_needs_no_options(self) -> None:
        stamped = self.tmp / "install.ps1"
        stamped.write_text(stamp.stamp(PS1.read_text(encoding="utf-8"), ".ps1", values(
            kind="inno", program="", rolling_asset="demo-setup.exe")), encoding="utf-8")
        setup = self.fake("demo-setup.cmd")
        write_sums(self.tmp, setup)
        for shell in self.each_shell():
            res = self.run_ps(shell, stamped, f"-File '{setup}'")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("/VERYSILENT", self.out_text())

    def test_invoke_expression_leaves_the_session_alone(self) -> None:
        # Through `irm ... | iex` the script runs in the caller's session: its strict mode and error
        # preference must stay inside, and a failure must not end the session.
        for shell in self.each_shell():
            command = (
                "$File = 'mine'; $Version = 'mine'; $Kind = 'mine'; "
                f"try {{ Get-Content -Raw '{PS1}' | Invoke-Expression }} catch {{ 'caught: ' + $_ }}; "
                "'after: ' + $ErrorActionPreference + ' ' + $File + ' ' + $Version + ' ' + $Kind"
            )
            res = subprocess.run([shell, "-NoProfile", "-NonInteractive", "-Command", command],
                                 capture_output=True, text=True, **HIDDEN)
            self.assertIn("caught: install.ps1:", res.stdout, res.stderr)
            self.assertIn("after: Continue mine mine mine", res.stdout)


class InstallLineTest(unittest.TestCase):
    """What the documents of the kit tell a person to type."""

    # A new powershell.exe whose command line switches the execution policy off and pipes a download into
    # Invoke-Expression is reported by Microsoft Defender as Trojan:Win32/Commando.B!ml (2026-11-14: a verdict on
    # the command line alone). The same as WRAPPED_INSTALL_LINE of publish.sh, which stops on it.
    WRAPPED = re.compile(r"(?i)-(?:ExecutionPolicy|ep|ex)\s+Bypass[^\n]*\|\s*(?:iex|Invoke-Expression)\b")
    # A download piped into Invoke-Expression, or made a script block: it goes around the mark of the browser and the
    # execution policy. A person downloads in the browser, checks SHA256SUMS and starts the setup (README, "How a
    # person installs on Windows"). The same as PIPED_INSTALL_LINE of publish.sh, which warns on it.
    PIPED = re.compile(
        r"(?i)(?:^|[^\w-])(?:irm|iwr|Invoke-RestMethod|Invoke-WebRequest)\s[^\n]*\|\s*(?:iex|Invoke-Expression)(?![\w-])"
        r"|\[scriptblock\]::Create\(\s*\(\s*(?:irm|iwr|Invoke-RestMethod|Invoke-WebRequest)(?![\w-])")

    def documents(self) -> list[Path]:
        return [KIT / "README.md", PS1]

    def test_no_document_wraps_the_download_in_a_bypass_command_line(self) -> None:
        for path in self.documents():
            with self.subTest(path=path.name):
                found = self.WRAPPED.search(path.read_text(encoding="utf-8"))
                self.assertIsNone(found, found and found.group(0))

    def test_no_document_pipes_a_download_into_iex(self) -> None:
        for path in self.documents():
            with self.subTest(path=path.name):
                found = self.PIPED.search(path.read_text(encoding="utf-8"))
                self.assertIsNone(found, found and found.group(0))

    def test_the_patterns_find_the_lines_of_before(self) -> None:
        url = "https://github.com/OWNER/NAME/releases/download/latest/install.ps1"
        reported = f'powershell -ExecutionPolicy Bypass -c "irm {url} | iex"'
        self.assertIsNotNone(self.WRAPPED.search(reported))
        self.assertIsNone(self.WRAPPED.search(f"irm {url} | iex"))
        self.assertIsNone(self.WRAPPED.search(r"powershell -ExecutionPolicy Bypass -File .\install.ps1"))
        for line in (f"irm {url} | iex", f"Invoke-RestMethod {url} | Invoke-Expression", f"IWR -useb {url}|IEX",
                     f"& ([scriptblock]::Create((irm {url}))) -InstallArgs '--autostart'", reported):
            with self.subTest(line=line):
                self.assertIsNotNone(self.PIPED.search(line))
        for line in ("Get-Content .\\SHA256SUMS | Select-String demo", "the setup confirm | iex-free",
                     "a download piped into `Invoke-Expression`", f"gh release download latest -R OWNER/NAME -p install.ps1",
                     "firm stuff | iex"):
            with self.subTest(line=line):
                self.assertIsNone(self.PIPED.search(line))

    def check_line(self) -> str:
        """The line of "How a person installs on Windows" that checks a download against SHA256SUMS."""
        text = (KIT / "README.md").read_text(encoding="utf-8")
        section = text.split("## How a person installs on Windows", 1)[1].split("\n## ", 1)[0]
        blocks = re.findall(r"```powershell\n\s*(.+?)\n\s*```", section, re.S)
        self.assertEqual(len(blocks), 1, "one check line in the section")
        return blocks[0].strip()

    def test_the_check_line_of_the_readme_tells_a_good_file_from_a_bad_one(self) -> None:
        # Run as it stands in the README, in each PowerShell, in a folder with the file and SHA256SUMS as the browser
        # leaves them. A changed file, a file not listed and a missing SHA256SUMS all say WRONG.
        line = self.check_line()
        self.assertIn("$f = 'demo-setup.exe'", line)
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
        setup = tmp / "demo-setup.exe"
        other = tmp / "other-setup.exe"
        other.write_bytes(b"other")

        def run(shell: str) -> str:
            res = subprocess.run([shell, "-NoProfile", "-NonInteractive", "-Command", line], capture_output=True,
                                 text=True, encoding="utf-8", errors="replace", cwd=tmp, **HIDDEN)
            return res.stdout.strip()

        for shell in POWERSHELLS:
            with self.subTest(shell=shell):
                setup.write_bytes(b"the setup")
                write_sums(tmp, setup)
                (tmp / "SHA256SUMS").write_text((tmp / "SHA256SUMS").read_text() +
                                                hashlib.sha256(b"other").hexdigest() + "  other-setup.exe\n")
                self.assertEqual(run(shell), "checksum ok")
                setup.write_bytes(b"the setup, changed")
                self.assertEqual(run(shell), "checksum WRONG: delete the file")
                setup.write_bytes(b"the setup")
                (tmp / "SHA256SUMS").write_text(hashlib.sha256(b"other").hexdigest() + "  other-setup.exe\n")
                self.assertEqual(run(shell), "checksum WRONG: delete the file")
                (tmp / "SHA256SUMS").unlink()
                self.assertTrue(run(shell).endswith("checksum WRONG: delete the file"))


FAKE_GH = r"""#!/usr/bin/env bash
printf '%s\n' "gh $*" >> "$GH_LOG"
if [ "$1" = "api" ] && [ -n "${GH_FAIL_PATCH:-}" ]; then
  echo "refusing to allow a GitHub App to create or update workflow" >&2; exit 1
fi
# The first GH_FAIL_UPLOADS uploads fail with GH_FAIL_MESSAGE (default: what GitHub said on 2026-11-06).
if [ "$1 $2" = "release upload" ] && [ -n "${GH_FAIL_UPLOADS:-}" ]; then
  n="$(cat "$GH_LOG.fails" 2>/dev/null || echo 0)"
  if [ "$n" -lt "$GH_FAIL_UPLOADS" ]; then
    echo "$((n + 1))" > "$GH_LOG.fails"
    echo "${GH_FAIL_MESSAGE:-HTTP 504: Gateway Timeout (https://uploads.github.com/repos/Owner/demo/releases/1/assets)}" >&2
    exit 1
  fi
fi
case "$1 $2" in
  "release create") : > "$GH_LOG.created" ;;
  "release download")
    # The assets of the build that is up lie in GH_ASSET_DIR.
    pattern="" dir=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --pattern) pattern="$2"; shift ;;
        --dir) dir="$2"; shift ;;
      esac
      shift
    done
    cp "$GH_ASSET_DIR/$pattern" "$dir/$pattern" || exit 1
    ;;
  "release view")
    # No release until one is made.
    if [ -n "${GH_NO_RELEASE:-}" ] && [ ! -e "$GH_LOG.created" ]; then echo "release not found" >&2; exit 1; fi
    # The first GH_FAIL_VIEWS questions fail with GH_VIEW_MESSAGE.
    if [ -n "${GH_FAIL_VIEWS:-}" ]; then
      n="$(cat "$GH_LOG.views" 2>/dev/null || echo 0)"
      if [ "$n" -lt "$GH_FAIL_VIEWS" ]; then
        echo "$((n + 1))" > "$GH_LOG.views"
        echo "${GH_VIEW_MESSAGE:-HTTP 504: Gateway Timeout}" >&2
        exit 1
      fi
    fi
    case " $* " in
      *" isDraft "*) printf '%s\n' "${GH_DRAFT:-true}" ;;
      *" assets "*) printf '%s\n' ${GH_ASSETS:-} ;;
    esac
    ;;
esac
exit 0
"""


class VersionJsonTest(unittest.TestCase):
    SHA = "b" * 40
    DATE = "2026-11-01T12:00:00Z"

    def test_the_rolling_build_says_what_it_is_told(self) -> None:
        doc = version_json.make("demo", "latest", "1.2.3", self.SHA, self.DATE)
        self.assertEqual(
            doc,
            {"schema": "release-kit-version/1", "app": "demo", "channel": "latest", "version": "1.2.3",
             "commit": self.SHA, "date": self.DATE},
        )

    def test_the_document_names_each_rolling_channel(self) -> None:
        for channel in ("latest", "nightly", "stable"):
            with self.subTest(channel=channel):
                self.assertEqual(version_json.make("demo", channel, "1.2.3", self.SHA, self.DATE)["channel"], channel)

    def test_a_rolling_build_not_told_its_version_says_null(self) -> None:
        doc = version_json.make("demo", "latest", "", self.SHA, self.DATE)
        self.assertIsNone(doc["version"])

    def test_a_release_has_the_version_of_its_tag(self) -> None:
        doc = version_json.make("demo", "v1.2.3", "", "", self.DATE)
        self.assertEqual((doc["version"], doc["commit"]), ("1.2.3", None))
        self.assertEqual(version_json.make("demo", "v1.2.3", "1.2.3", "", self.DATE)["version"], "1.2.3")

    def test_a_release_refuses_another_version_than_its_tag(self) -> None:
        with self.assertRaises(version_json.VersionError):
            version_json.make("demo", "v1.2.3", "1.2.4")

    def test_what_a_field_may_not_hold_is_refused(self) -> None:
        for args in (
            ("de mo", "latest"),
            ("demo", "main"),
            ("demo", "latest", "one"),
            ("demo", "latest", "1.2.3", "abc"),
            ("demo", "latest", "1.2.3", self.SHA, "yesterday"),
        ):
            with self.subTest(args=args), self.assertRaises(version_json.VersionError):
                version_json.make(*args)

    def test_the_date_defaults_to_now_in_utc(self) -> None:
        self.assertRegex(version_json.make("demo", "latest")["date"], version_json.DATE.pattern)

    def test_cli_writes_json_and_writes_nothing_on_refusal(self) -> None:
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
        out = tmp / "version.json"
        self.assertEqual(version_json.main([str(out), "--app", "demo", "--channel", "latest", "--version", "1.0.0"]), 0)
        self.assertEqual(json.loads(out.read_text(encoding="utf-8"))["version"], "1.0.0")
        out.unlink()
        self.assertEqual(version_json.main([str(out), "--app", "demo", "--channel", "nope"]), 1)
        self.assertFalse(out.exists())


@unittest.skipUnless(BASH_EXE and shutil.which("python3" if not WINDOWS else "python"), "no bash")
class PublishTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        gh = self.bin / "gh"
        gh.write_text(FAKE_GH, encoding="utf-8", newline="\n")
        gh.chmod(0o755)
        self.log = self.tmp / "gh.log"
        self.dist = self.tmp / "dist"
        self.dist.mkdir()
        (self.dist / "demo-hub-windows-x86_64.exe").write_bytes(b"windows")
        (self.dist / "demo-hub-linux-x86_64.tar.gz").write_bytes(b"linux")

    def publish(self, **env: str) -> subprocess.CompletedProcess[str]:
        full = dict(
            os.environ,
            PATH=f"{self.bin}{os.pathsep}{os.environ['PATH']}",
            GH_LOG=self.log.as_posix(),
            GITHUB_REPOSITORY="Owner/demo",
            KIT=KIT.as_posix(),
            FILES=self.dist.as_posix(),
            EXPECT="2",
            APP="demo",
            SHA="a" * 40,
            TAG="latest",
            WINDOWS_KIND="hub",
            WINDOWS_PROGRAM="demo-hub.exe",
            WINDOWS_RELEASE_ASSET="demo-hub-{version}-{triple}.zip",
            WINDOWS_ROLLING_ASSET="demo-hub-windows-x86_64.exe",
            UNIX_KIND="hub",
            UNIX_PROGRAM="demo-hub",
            UNIX_RELEASE_ASSET="demo-hub-{version}-{triple}.tar.gz",
            UNIX_ROLLING_ASSET="demo-hub-linux-x86_64.tar.gz",
            PYTHON=sys.executable.replace("\\", "/"),
            GH_WAIT="0",
        )
        full.update(env)
        if WINDOWS:
            # Git Bash finds the fake gh by its POSIX path.
            full["PATH"] = "/" + self.bin.as_posix().replace(":", "", 1) + ":" + "/usr/bin:/bin:" + os.environ["PATH"]
        # In a folder of its own: publish.sh reads README.md and README.<lang>.md of the folder it runs in.
        return subprocess.run([BASH_EXE, PUBLISH.as_posix()], capture_output=True, text=True, env=full,
                              cwd=self.tmp, **HIDDEN)

    def calls(self) -> list[str]:
        return self.log.read_text().splitlines() if self.log.exists() else []

    def test_rolling_order_sums_first_out_and_words_last(self) -> None:
        res = self.publish(GH_ASSETS="SHA256SUMS demo-hub-windows-x86_64.exe old-name.exe")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        calls = self.calls()
        kinds = [c.split(" --repo")[0] for c in calls]
        first_delete = kinds.index("gh release delete-asset latest SHA256SUMS")
        upload = next(i for i, c in enumerate(kinds) if c.startswith("gh release upload latest demo-hub"))
        stale = kinds.index("gh release delete-asset latest old-name.exe")
        sums = kinds.index("gh release upload latest SHA256SUMS")
        tag = next(i for i, c in enumerate(calls) if "git/refs/tags/latest" in c)
        edit = next(i for i, c in enumerate(kinds) if c.startswith("gh release edit latest"))
        self.assertLess(first_delete, upload)
        self.assertLess(upload, stale)
        self.assertLess(stale, sums)
        self.assertLess(sums, tag)
        self.assertLess(tag, edit)
        self.assertIn("Rolling build (aaaaaaa)", calls[edit])
        self.assertIn("install.ps1", calls[upload])
        self.assertIn("install.sh", calls[upload])
        self.assertIn("SHA256SUMS", res.stdout + "".join(calls))
        self.assertIn("install.ps1", res.stdout)

    def test_a_passing_error_on_the_question_is_asked_again_and_creates_nothing(self) -> None:
        res = self.publish(GH_FAIL_VIEWS="1")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertNotIn("gh release create", "\n".join(self.calls()))

    def test_a_failed_question_is_no_missing_release(self) -> None:
        for tag, title in (("latest", ""), ("v1.2.3", "demo v1.2.3")):
            with self.subTest(tag=tag):
                self.log.unlink(missing_ok=True)
                Path(f"{self.log}.views").unlink(missing_ok=True)
                res = self.publish(TAG=tag, TITLE=title, GH_FAIL_VIEWS="9", GH_VIEW_MESSAGE="HTTP 401: Bad credentials")
                self.assertNotEqual(res.returncode, 0, res.stdout)
                self.assertIn("HTTP 401: Bad credentials", res.stderr)
                sent = [c for c in self.calls() if not c.startswith("gh release view")]
                self.assertEqual(sent, [])

    WRAPPED = 'powershell -ExecutionPolicy Bypass -c "irm https://github.com/Owner/demo/releases/download/{tag}/install.ps1 | iex"\n'

    def test_notes_with_the_wrapped_install_line_are_refused_before_anything_is_sent(self) -> None:
        notes = self.tmp / "notes.md"
        notes.write_text("Install it:\n\n```\n" + self.WRAPPED + "```\n", encoding="utf-8")
        res = self.publish(NOTES_FILE=notes.as_posix())
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("notes.md:4 wraps the install line", res.stderr)
        self.assertEqual(self.calls(), [], "nothing was sent")

    def test_a_readme_with_the_wrapped_install_line_is_refused(self) -> None:
        # Also a translation, and the other spellings of the switch and of Invoke-Expression.
        for name, line in (("README.md", self.WRAPPED),
                           ("README.de.md", "powershell -ep bypass -c \"irm https://x/install.ps1 | Invoke-Expression\"\n")):
            with self.subTest(name=name):
                readme = self.tmp / name
                readme.write_text("# demo\n" + line, encoding="utf-8")
                res = self.publish()
                readme.unlink()
                self.assertNotEqual(res.returncode, 0)
                self.assertIn(f"{name}:2 wraps the install line", res.stderr)
                self.assertEqual(self.calls(), [])

    def test_the_line_as_it_is_typed_and_the_words_about_the_wrapper_pass_with_a_warning(self) -> None:
        # What the apps wrote from 2026-11-14 on: the plain line, and a sentence that names the wrapper without a pipe.
        # It passes, so that an app can take a newer kit before it changes its pages, and is warned about in each.
        notes = self.tmp / "notes.md"
        notes.write_text(
            "irm https://github.com/Owner/demo/releases/download/{tag}/install.ps1 | iex\n\n"
            "Wrapped in a new `powershell -ExecutionPolicy Bypass -c \"...\"`, Microsoft Defender reports it.\n"
            "A saved script runs as `powershell -ExecutionPolicy Bypass -File .\\install.ps1`.\n",
            encoding="utf-8")
        (self.tmp / "README.md").write_text(notes.read_text(encoding="utf-8"), encoding="utf-8")
        res = self.publish(NOTES_FILE=notes.as_posix())
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("::warning::release-kit publish: README.md:1 pipes a download into iex", res.stderr)
        self.assertIn("notes.md:1 pipes a download into iex", res.stderr)

    def test_a_script_block_of_a_download_is_warned_about_too(self) -> None:
        (self.tmp / "README.de.md").write_text(
            "# demo\n\n& ([scriptblock]::Create((irm https://x/install.ps1))) -InstallArgs '--shortcut'\n",
            encoding="utf-8")
        res = self.publish()
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("README.de.md:3 pipes a download into iex", res.stderr)

    def test_the_way_through_the_browser_passes_without_a_warning(self) -> None:
        # The check line of the kit's README, and words about the line of before.
        (self.tmp / "README.md").write_text(
            "Download the setup and SHA256SUMS, then:\n\n"
            "$f = 'demo-setup.exe'; if ((Get-Content .\\SHA256SUMS) -match \"^$((Get-FileHash .\\$f).Hash)\") { 'ok' }\n"
            "No line that pipes a download into `Invoke-Expression` any more.\n",
            encoding="utf-8")
        res = self.publish()
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertNotIn("::warning::release-kit publish: README.md", res.stderr)

    def uploads(self) -> list[str]:
        return [c for c in self.calls() if c.startswith("gh release upload")]

    def test_a_passing_error_of_github_is_tried_again(self) -> None:
        # Two 504s: the first upload of the files is made three times, then everything goes on as usual.
        res = self.publish(GH_FAIL_UPLOADS="2")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        uploads = self.uploads()
        self.assertEqual(len(uploads), 4, uploads)
        self.assertTrue(all("demo-hub-windows-x86_64.exe" in c for c in uploads[:3]), uploads)
        self.assertIn("SHA256SUMS", uploads[3])
        self.assertIn("attempt 1 of 4", res.stderr)
        self.assertNotIn("attempt", res.stdout, "the note goes to stderr, never into an output that is read")

    def test_the_upload_of_the_checksums_is_tried_again_too(self) -> None:
        # The case of 2026-11-06: the files are up, the 504 hits SHA256SUMS.
        log = self.log.as_posix()
        Path(log + ".fails").write_text("0")
        gh = self.bin / "gh"
        gh.write_text(
            FAKE_GH.replace('"$1 $2" = "release upload" ]', '"$1 $2 $3 $4" = "release upload latest SHA256SUMS" ]'),
            encoding="utf-8",
            newline="\n",
        )
        res = self.publish(GH_FAIL_UPLOADS="3")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        sums = [c for c in self.uploads() if c.startswith("gh release upload latest SHA256SUMS")]
        self.assertEqual(len(sums), 4, sums)
        self.assertTrue(any("git/refs/tags/latest" in c for c in self.calls()), "and then the tag moves")

    def test_a_passing_error_that_stays_fails_after_the_last_try(self) -> None:
        res = self.publish(GH_FAIL_UPLOADS="99", GH_TRIES="3")
        self.assertNotEqual(res.returncode, 0)
        self.assertEqual(len(self.uploads()), 3)
        self.assertFalse(any("git/refs/tags/latest" in c for c in self.calls()), "the tag stays where it was")

    def test_an_error_that_will_not_pass_is_not_tried_again(self) -> None:
        res = self.publish(GH_FAIL_UPLOADS="1", GH_FAIL_MESSAGE="HTTP 422: Validation Failed (already_exists)")
        self.assertNotEqual(res.returncode, 0)
        self.assertEqual(len(self.uploads()), 1)
        self.assertIn("HTTP 422", res.stderr)

    def test_a_release_draft_is_tried_again_as_well(self) -> None:
        res = self.publish(TAG="v1.2.3", SHA="", VERSION="", GH_FAIL_UPLOADS="1")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(len(self.uploads()), 2)

    def test_the_first_rolling_build_makes_the_pre_release(self) -> None:
        res = self.publish(GH_NO_RELEASE="1")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        create = next(c for c in self.calls() if c.startswith("gh release create latest"))
        for flag in ("--prerelease", "--latest=false", "--target " + "a" * 40):
            self.assertIn(flag, create)

    def test_nightly_and_stable_go_to_the_release_of_their_own_name(self) -> None:
        for tag, label in (("nightly", "Nightly build"), ("stable", "Stable build")):
            with self.subTest(tag=tag):
                self.log.unlink(missing_ok=True)
                res = self.publish(TAG=tag)
                self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
                calls = self.calls()
                self.assertTrue(any(c.startswith(f"gh release upload {tag} demo-hub") for c in calls), calls)
                self.assertTrue(any(f"git/refs/tags/{tag}" in c for c in calls), calls)
                edit = next(c for c in calls if c.startswith(f"gh release edit {tag}"))
                self.assertIn(f"{label} (aaaaaaa)", edit)
                self.assertFalse(any(" latest " in c for c in calls), "nothing of latest is touched")

    def test_the_first_nightly_build_makes_its_pre_release(self) -> None:
        res = self.publish(TAG="nightly", GH_NO_RELEASE="1")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        create = next(c for c in self.calls() if c.startswith("gh release create nightly"))
        self.assertIn("--prerelease", create)

    def test_a_tag_that_is_no_channel_is_refused(self) -> None:
        res = self.publish(TAG="weekly")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("latest, nightly, stable or vX.Y.Z", res.stderr)

    def test_a_tag_that_cannot_move_still_names_the_commit(self) -> None:
        res = self.publish(GH_FAIL_PATCH="1")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("::warning::", res.stderr)
        self.assertTrue(any(c.startswith("gh release edit latest") and "aaaaaaa" in c for c in self.calls()))

    def test_a_missing_system_publishes_nothing(self) -> None:
        (self.dist / "demo-hub-linux-x86_64.tar.gz").unlink()
        res = self.publish()
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("instead of 2", res.stderr)
        self.assertEqual(self.calls(), [])

    def test_release_makes_a_draft_and_attaches(self) -> None:
        res = self.publish(TAG="v1.2.3", SHA="", GH_NO_RELEASE="1")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        calls = self.calls()
        self.assertTrue(any(c.startswith("gh release create v1.2.3") and "--draft" in c for c in calls), calls)
        upload = next(c for c in calls if c.startswith("gh release upload v1.2.3"))
        for name in ("install.ps1", "install.sh", "SHA256SUMS", "demo-hub-windows-x86_64.exe"):
            self.assertIn(name, upload)
        self.assertFalse(any("git/refs/tags" in c for c in calls), "a release tag is never moved")

    def test_a_windows_only_release_has_no_install_sh(self) -> None:
        # An app built for Windows only (the desktop apps on the author's runner): no unix inputs, one file.
        (self.dist / "demo-hub-linux-x86_64.tar.gz").unlink()
        res = self.publish(TAG="v1.2.3", SHA="", GH_NO_RELEASE="1", EXPECT="1", UNIX_KIND="", UNIX_PROGRAM="",
                           UNIX_RELEASE_ASSET="", UNIX_ROLLING_ASSET="")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        upload = next(c for c in self.calls() if c.startswith("gh release upload v1.2.3"))
        self.assertIn("install.ps1", upload)
        self.assertNotIn("install.sh", upload)

    def test_the_companion_is_stamped_and_must_be_built(self) -> None:
        keep = self.keep_uploads()
        for tag, sha, name in (("latest", "a" * 40, "demo-app-windows-x86_64.exe"),
                               ("v1.2.3", "", "demo-app-1.2.3-x86_64-pc-windows-msvc.exe")):
            with self.subTest(tag=tag):
                named = dict(TAG=tag, SHA=sha, WINDOWS_ROLLING_COMPANION="demo-app-windows-x86_64.exe",
                             WINDOWS_RELEASE_COMPANION="demo-app-{version}-{triple}.exe")
                before = len(self.calls())
                res = self.publish(**named)
                self.assertNotEqual(res.returncode, 0)
                self.assertIn(f"the companion {name} is not among the files of {tag}", res.stderr)
                self.assertEqual(len(self.calls()), before, "nothing was sent")
                (self.dist / name).write_bytes(b"window")
                res = self.publish(EXPECT="3", GH_NO_RELEASE="1", **named)
                self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
                self.assertIn("$StampRollingCompanion = 'demo-app-windows-x86_64.exe'",
                              (keep / "install.ps1").read_text(encoding="utf-8"))
                self.assertIn(name, (keep / "SHA256SUMS").read_text(encoding="utf-8"))
                (self.dist / name).unlink()

    def test_the_macos_inputs_are_stamped_beside_the_unix_ones(self) -> None:
        keep = self.keep_uploads()
        (self.dist / "demo-macos-aarch64.app.tar.gz").write_bytes(b"mac")
        res = self.publish(TAG="latest", EXPECT="3", UNIX_KIND="appimage", UNIX_PROGRAM="demo",
                           UNIX_ROLLING_ASSET="demo-linux-x86_64.tar.gz", MACOS_KIND="app", MACOS_PROGRAM="Demo.app",
                           MACOS_RELEASE_ASSET="demo_{version}_aarch64.app.tar.gz",
                           MACOS_ROLLING_ASSET="demo-macos-aarch64.app.tar.gz")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        script = (keep / "install.sh").read_text(encoding="utf-8")
        self.assertIn('STAMP_KIND="appimage"', script)
        self.assertIn('STAMP_MACOS_KIND="app"', script)
        self.assertIn('STAMP_MACOS_ROLLING_ASSET="demo-macos-aarch64.app.tar.gz"', script)

    def test_macos_inputs_alone_make_an_install_sh(self) -> None:
        keep = self.keep_uploads()
        res = self.publish(TAG="latest", EXPECT="2", UNIX_KIND="", UNIX_PROGRAM="", UNIX_RELEASE_ASSET="",
                           UNIX_ROLLING_ASSET="", MACOS_KIND="app", MACOS_PROGRAM="Demo.app",
                           MACOS_RELEASE_ASSET="d.app.tar.gz", MACOS_ROLLING_ASSET="d.app.tar.gz")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn('STAMP_MACOS_PROGRAM="Demo.app"', (keep / "install.sh").read_text(encoding="utf-8"))

    def test_a_draft_of_an_earlier_cut_gets_the_words_of_this_one(self) -> None:
        notes = self.tmp / "notes.md"
        notes.write_text("the words of this cut\n")
        res = self.publish(TAG="v1.2.3", SHA="", GH_DRAFT="true", NOTES_FILE=notes.as_posix())
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        calls = self.calls()
        self.assertFalse(any(c.startswith("gh release create") for c in calls), "the draft is there")
        self.assertTrue(any(c.startswith("gh release edit v1.2.3") and "--notes-file" in c for c in calls), calls)

    def test_the_title_and_the_tag_in_the_notes(self) -> None:
        notes = self.tmp / "notes.md"
        notes.write_text("install: .../download/{tag}/install.sh\n")
        sent = self.tmp / "sent-notes.md"
        gh = self.bin / "gh"
        copy = f'if [ "$1 $2" = "release create" ]; then for a in "$@"; do [ -f "$a" ] && cp "$a" "{sent.as_posix()}"; done; fi\n'
        self.assertTrue(FAKE_GH.endswith("exit 0\n"))
        gh.write_text(FAKE_GH[: -len("exit 0\n")] + copy + "exit 0\n", encoding="utf-8", newline="\n")
        res = self.publish(TAG="v1.2.3", SHA="", GH_NO_RELEASE="1", NOTES_FILE=notes.as_posix(),
                           TITLE="demo v1.2.3")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        create = next(c for c in self.calls() if c.startswith("gh release create v1.2.3"))
        self.assertIn('--title demo v1.2.3', create)
        self.assertEqual(sent.read_text().strip(), "install: .../download/v1.2.3/install.sh")

    def test_the_title_defaults_to_the_tag(self) -> None:
        res = self.publish(TAG="v1.2.3", SHA="", GH_NO_RELEASE="1")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        create = next(c for c in self.calls() if c.startswith("gh release create v1.2.3"))
        self.assertIn("--title v1.2.3", create)

    def test_a_title_of_two_lines_is_refused(self) -> None:
        res = self.publish(TAG="v1.2.3", SHA="", GH_NO_RELEASE="1", TITLE="one\ntwo")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("title must be one line", res.stderr)
        self.assertEqual(self.calls(), [])

    def test_the_title_of_a_draft_that_is_there_follows(self) -> None:
        res = self.publish(TAG="v1.2.3", SHA="", GH_DRAFT="true", TITLE="demo v1.2.3")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        edit = next(c for c in self.calls() if c.startswith("gh release edit v1.2.3"))
        self.assertIn("--title demo v1.2.3", edit)

    def test_a_published_release_is_not_touched(self) -> None:
        res = self.publish(TAG="v1.2.3", SHA="", GH_DRAFT="false")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("never cut again", res.stderr)
        self.assertFalse(any("upload" in c for c in self.calls()))

    def test_an_extra_file_may_not_shadow_a_script(self) -> None:
        extra = self.tmp / "install.ps1"
        extra.write_text("x")
        res = self.publish(EXTRA=extra.as_posix())
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("two files are called install.ps1", res.stderr)
        self.assertEqual(self.calls(), [])

    def notices_dist(self, with_notice: bool) -> Path:
        """A dist folder whose archives (tar.gz and zip) hold THIRD_PARTY_NOTICES.md, or do not."""
        import io
        import tarfile
        import zipfile

        notice = self.tmp / "THIRD_PARTY_NOTICES.md"
        notice.write_text("emojibase-data MIT\n", encoding="utf-8")
        with tarfile.open(self.dist / "demo-hub-linux-x86_64.tar.gz", "w:gz") as t:
            names = ["demo-hub"] + (["THIRD_PARTY_NOTICES.md"] if with_notice else [])
            for name in names:
                info = tarfile.TarInfo("./" + name)
                info.size = 1
                t.addfile(info, io.BytesIO(b"x"))
        with zipfile.ZipFile(self.dist / "demo-hub-win.zip", "w") as z:
            z.writestr("demo-hub.exe", "x")
            if with_notice:
                z.writestr("THIRD_PARTY_NOTICES.md", "x")
        return notice

    def test_notices_in_every_archive_are_attached_too(self) -> None:
        notice = self.notices_dist(True)
        res = self.publish(NOTICES=notice.as_posix(), EXPECT="3")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("THIRD_PARTY_NOTICES.md", "".join(self.calls()))

    def test_an_archive_without_the_notices_stops_the_publish(self) -> None:
        notice = self.notices_dist(False)
        res = self.publish(NOTICES=notice.as_posix(), EXPECT="3")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("does not hold THIRD_PARTY_NOTICES.md", res.stderr)
        self.assertEqual(self.calls(), [])

    def test_a_missing_notices_file_stops_the_publish(self) -> None:
        res = self.publish(NOTICES=(self.tmp / "none.md").as_posix())
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("no such notices file", res.stderr)
        self.assertEqual(self.calls(), [])

    def test_the_stamped_scripts_carry_the_channel(self) -> None:
        # A fake gh that keeps a copy of what is uploaded.
        keep = self.tmp / "kept"
        keep.mkdir()
        gh = self.bin / "gh"
        copy = f'if [ "$1 $2" = "release upload" ]; then for f in "$@"; do [ -f "$f" ] && cp "$f" "{keep.as_posix()}/"; done; fi\n'
        self.assertTrue(FAKE_GH.endswith("exit 0\n"))
        gh.write_text(FAKE_GH[: -len("exit 0\n")] + copy + "exit 0\n", encoding="utf-8", newline="\n")
        res = self.publish(TAG="v2.0.0", SHA="", GH_NO_RELEASE="1")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("$StampChannel = 'v2.0.0'", (keep / "install.ps1").read_text(encoding="utf-8"))
        self.assertIn('STAMP_CHANNEL="v2.0.0"', (keep / "install.sh").read_text(encoding="utf-8"))
        sums = (keep / "SHA256SUMS").read_text()
        for name in ("install.ps1", "install.sh", "demo-hub-windows-x86_64.exe", "demo-hub-linux-x86_64.tar.gz"):
            self.assertIn(f"  {name}", sums)
        self.assertEqual(
            sums.split()[sums.split().index("install.ps1") - 1], sha(keep / "install.ps1"),
            "the checksum is of the stamped script",
        )

    def keep_uploads(self) -> Path:
        """A fake gh that keeps a copy of every file it is asked to upload."""
        keep = self.tmp / "kept"
        keep.mkdir()
        gh = self.bin / "gh"
        copy = f'if [ "$1 $2" = "release upload" ]; then for f in "$@"; do [ -f "$f" ] && cp "$f" "{keep.as_posix()}/"; done; fi\n'
        gh.write_text(FAKE_GH[: -len("exit 0\n")] + copy + "exit 0\n", encoding="utf-8", newline="\n")
        return keep

    def test_the_rolling_build_carries_version_json_listed_in_the_sums(self) -> None:
        keep = self.keep_uploads()
        res = self.publish(VERSION="1.4.0", GH_ASSETS="SHA256SUMS version.json")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        doc = json.loads((keep / "version.json").read_text(encoding="utf-8"))
        self.assertEqual((doc["app"], doc["channel"], doc["version"], doc["commit"]), ("demo", "latest", "1.4.0", "a" * 40))
        sums = (keep / "SHA256SUMS").read_text()
        self.assertEqual(sums.split()[sums.split().index("version.json") - 1], sha(keep / "version.json"))
        first = next(c for c in self.calls() if c.startswith("gh release upload latest demo-hub"))
        self.assertIn("version.json", first)
        self.assertFalse(any("delete-asset latest version.json" in c for c in self.calls()), "this build has it")

    def test_a_release_carries_the_version_of_its_tag(self) -> None:
        keep = self.keep_uploads()
        res = self.publish(TAG="v2.0.1", SHA="", GH_NO_RELEASE="1")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        doc = json.loads((keep / "version.json").read_text(encoding="utf-8"))
        self.assertEqual((doc["channel"], doc["version"], doc["commit"]), ("v2.0.1", "2.0.1", None))

    def test_a_release_with_another_version_publishes_nothing(self) -> None:
        res = self.publish(TAG="v2.0.1", SHA="", VERSION="2.0.2", GH_NO_RELEASE="1")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("not the version of the tag", res.stderr)
        self.assertEqual(self.calls(), [])

    def test_a_file_called_version_json_may_not_be_given(self) -> None:
        (self.dist / "version.json").write_text("{}")
        res = self.publish(EXPECT="3")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("two files are called version.json", res.stderr)
        self.assertEqual(self.calls(), [])

    # ── the two halves, with the attestation between them ─────────────────────

    def stage_dir(self) -> Path:
        return self.tmp / "stage"

    def test_stage_sends_nothing_and_leaves_files_and_sums(self) -> None:
        res = self.publish(STEP="stage", STAGE=self.stage_dir().as_posix())
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(self.calls(), [], "staging talks to nobody")
        staged = sorted(p.name for p in self.stage_dir().iterdir())
        self.assertIn("install.ps1", staged)
        self.assertIn("version.json", staged)
        self.assertNotIn("SHA256SUMS", staged, "the checksums lie beside the stage, so attest reads them as a list")
        sums = Path(self.stage_dir().as_posix() + ".sums").read_text().splitlines()
        self.assertEqual(sorted(line.split("  ", 1)[1] for line in sums), staged)

    def test_upload_sends_the_staged_bytes_without_staging_again(self) -> None:
        stage = self.stage_dir().as_posix()
        self.assertEqual(self.publish(STEP="stage", STAGE=stage).returncode, 0)
        before = (self.stage_dir() / "version.json").read_bytes()
        res = self.publish(STEP="upload", STAGE=stage, FILES=(self.tmp / "nowhere").as_posix())
        # FILES is not read again: the upload goes by the stage alone (the folder need not even be there).
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual((self.stage_dir() / "version.json").read_bytes(), before, "version.json is not made again")
        uploads = self.uploads()
        self.assertTrue(any("install.ps1" in c for c in uploads), uploads)
        self.assertTrue(any("SHA256SUMS" in c for c in uploads), uploads)

    def test_upload_refuses_a_file_changed_after_staging(self) -> None:
        stage = self.stage_dir().as_posix()
        self.assertEqual(self.publish(STEP="stage", STAGE=stage).returncode, 0)
        (self.stage_dir() / "demo-hub-windows-x86_64.exe").write_bytes(b"swapped")
        res = self.publish(STEP="upload", STAGE=stage)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("changed after it was staged", res.stderr)
        self.assertEqual(self.uploads(), [], "nothing goes up")

    def test_upload_refuses_a_file_added_after_staging(self) -> None:
        stage = self.stage_dir().as_posix()
        self.assertEqual(self.publish(STEP="stage", STAGE=stage).returncode, 0)
        (self.stage_dir() / "extra.exe").write_bytes(b"not attested")
        res = self.publish(STEP="upload", STAGE=stage)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("no longer holds the files of its checksums", res.stderr)
        self.assertEqual(self.uploads(), [])

    def test_upload_without_a_stage_fails(self) -> None:
        res = self.publish(STEP="upload", STAGE=self.stage_dir().as_posix())
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("nothing staged", res.stderr)
        self.assertEqual(self.calls(), [])

    def test_a_step_needs_a_stage_and_a_known_name(self) -> None:
        res = self.publish(STEP="stage")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("needs STAGE", res.stderr)
        res = self.publish(STEP="both", STAGE=self.stage_dir().as_posix())
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("step must be all, stage or upload", res.stderr)

    def test_attest_without_an_oidc_token_says_what_the_job_lacks(self) -> None:
        env = {k: v for k, v in os.environ.items() if k != "ACTIONS_ID_TOKEN_REQUEST_URL"}
        with unittest.mock.patch.dict(os.environ, env, clear=True):
            res = self.publish(STEP="stage", STAGE=self.stage_dir().as_posix(), ATTEST="true")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("id-token: write", res.stderr)
        self.assertFalse(self.stage_dir().exists(), "nothing staged")
        res = self.publish(STEP="stage", STAGE=self.stage_dir().as_posix(), ATTEST="true",
                           ACTIONS_ID_TOKEN_REQUEST_URL="https://example.invalid/token")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    def test_a_stage_that_is_not_empty_is_refused(self) -> None:
        self.stage_dir().mkdir()
        (self.stage_dir() / "left-over").write_text("x")
        res = self.publish(STEP="stage", STAGE=self.stage_dir().as_posix())
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("is not empty", res.stderr)


@unittest.skipUnless(BASH_EXE and shutil.which("python3" if not WINDOWS else "python"), "no bash")
class PublishKeepTest(unittest.TestCase):
    """KEEP: a system this run could not build keeps the file of the build that is up (no Mac from GitHub)."""

    OLD = "c" * 40
    MAC = "demo-hub-aarch64-apple-darwin.tar.gz"

    setUp = PublishTest.setUp
    publish = PublishTest.publish
    calls = PublishTest.calls
    uploads = PublishTest.uploads
    keep_uploads = PublishTest.keep_uploads

    def up(self, record: bool = True, sums: bool = True, content: bytes = b"old mac") -> dict[str, str]:
        """The build that is up: the Mac file, its version.json (with or without `files`) and its SHA256SUMS."""
        folder = self.tmp / "up"
        folder.mkdir()
        (folder / self.MAC).write_bytes(content)
        doc: dict[str, object] = {"schema": "release-kit-version/1", "commit": self.OLD}
        if record:
            doc["files"] = {self.MAC: {"commit": self.OLD, "sha256": hashlib.sha256(b"old mac").hexdigest()}}
        (folder / "version.json").write_text(json.dumps(doc), encoding="utf-8")
        assets = [self.MAC, "version.json", "old-name.exe"]
        if sums:
            (folder / "SHA256SUMS").write_bytes(
                "".join(f"{sha(folder / n)}  {n}\n" for n in (self.MAC, "version.json")).encode()
            )
            assets.append("SHA256SUMS")
        return dict(KEEP=self.MAC, GH_ASSETS=" ".join(assets), GH_ASSET_DIR=folder.as_posix())

    def doc(self, kept: Path) -> dict:
        return json.loads((kept / "version.json").read_text(encoding="utf-8"))

    def assert_kept(self, env: dict[str, str]) -> None:
        kept = self.keep_uploads()
        res = self.publish(**env)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        sums = dict(reversed(line.split("  ", 1)) for line in (kept / "SHA256SUMS").read_text().splitlines())
        self.assertEqual(sums[self.MAC], hashlib.sha256(b"old mac").hexdigest())
        self.assertEqual(sums["version.json"], sha(kept / "version.json"))
        self.assertEqual(list(sums), sorted(sums), "one sorted list")
        doc = self.doc(kept)
        self.assertEqual(doc["commit"], "a" * 40)
        self.assertEqual(doc["files"][self.MAC]["commit"], self.OLD)
        self.assertEqual(doc["files"]["demo-hub-windows-x86_64.exe"]["commit"], "a" * 40)
        calls = self.calls()
        self.assertFalse(any(f"delete-asset latest {self.MAC}" in c for c in calls), calls)
        self.assertTrue(any("delete-asset latest old-name.exe" in c for c in calls), "what nobody keeps still goes")
        self.assertFalse(any(self.MAC in c for c in self.uploads()), "the file on the release is left as it is")
        self.assertIn(f"`{self.MAC}` was not built this time: it is still the file of commit `{self.OLD}`",
                      self.notes.read_text(encoding="utf-8"))

    def publish(self, **env: str) -> subprocess.CompletedProcess[str]:  # noqa: F811
        # A copy of the words of the page, which publish.sh removes at its end.
        gh = self.bin / "gh"
        self.notes = self.tmp / "page.md"
        copy = (f'if [ "$1 $2" = "release edit" ]; then while [ "$#" -gt 0 ]; do [ "$1" = "--notes-file" ] && '
                f'cp "$2" "{self.notes.as_posix()}"; shift; done; fi\n')
        text = gh.read_text(encoding="utf-8")
        if copy not in text:
            gh.write_text(text[: -len("exit 0\n")] + copy + "exit 0\n", encoding="utf-8", newline="\n")
        return PublishTest.publish(self, **env)

    def test_the_file_of_the_build_that_is_up_stays_with_its_commit(self) -> None:
        self.assert_kept(self.up())

    def test_a_build_from_before_the_record_tells_by_its_checksums(self) -> None:
        self.assert_kept(self.up(record=False))

    def test_a_publish_that_stopped_left_no_checksums_and_the_record_still_tells(self) -> None:
        self.assert_kept(self.up(sums=False))

    def refused(self, env: dict[str, str], said: str) -> None:
        res = self.publish(**env)
        self.assertNotEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn(said, res.stderr)
        self.assertEqual(self.uploads(), [], "nothing goes up")
        self.assertFalse(any("delete-asset" in c for c in self.calls()), "nothing is taken off")

    def test_bytes_the_record_does_not_name_stop_the_publish(self) -> None:
        self.refused(self.up(content=b"another mac"), "does not tell which commit")

    def test_no_record_and_no_checksums_stop_the_publish(self) -> None:
        self.refused(self.up(record=False, sums=False), "does not tell which commit")

    def test_a_build_without_version_json_stops_the_publish(self) -> None:
        env = self.up()
        env["GH_ASSETS"] = self.MAC
        self.refused(env, "has no version.json")

    def test_nothing_to_keep_publishes_without_the_file_and_says_so(self) -> None:
        kept = self.keep_uploads()
        res = self.publish(KEEP=self.MAC, GH_ASSETS="SHA256SUMS")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("nothing to keep", res.stderr)
        self.assertNotIn(self.MAC, (kept / "SHA256SUMS").read_text())
        self.assertEqual(self.doc(kept)["missing"], [self.MAC])

    def test_the_first_build_of_a_channel_has_nothing_to_keep(self) -> None:
        res = self.publish(KEEP=self.MAC, GH_NO_RELEASE="1")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    def test_a_file_of_this_build_cannot_be_kept(self) -> None:
        env = self.up()
        env["KEEP"] = "demo-hub-windows-x86_64.exe"
        self.refused(env, "is part of this build")

    def test_what_the_kit_makes_and_a_path_cannot_be_kept(self) -> None:
        for name, said in (("SHA256SUMS", "cannot be kept"), ("version.json", "is part of this build|cannot be kept"),
                           ("../x", "not a plain word")):
            with self.subTest(name=name):
                res = self.publish(KEEP=name, GH_ASSETS=name)
                self.assertNotEqual(res.returncode, 0)
                self.assertRegex(res.stderr, said)

    def test_a_release_keeps_nothing(self) -> None:
        res = self.publish(TAG="v2.0.1", SHA="", KEEP=self.MAC, GH_NO_RELEASE="1")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("keep is for a rolling build", res.stderr)

    def test_the_two_halves_keep_the_same_file(self) -> None:
        env = self.up()
        stage = (self.tmp / "stage").as_posix()
        res = self.publish(STEP="stage", STAGE=stage, **env)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(self.uploads(), [])
        self.assertNotIn(self.MAC, Path(stage + ".sums").read_text(), "only what this run built is attested")
        res = self.publish(STEP="upload", STAGE=stage, **env)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("1 kept from an earlier build", res.stdout)


class PublishActionTest(unittest.TestCase):
    """The action attests between the two halves of publish.sh, pinned, and only the staged checksums."""

    def test_stage_attest_upload_in_this_order(self) -> None:
        text = (KIT / "publish" / "action.yml").read_text(encoding="utf-8")
        steps = text[text.index("\nruns:") :]
        order = [steps.index(word) for word in ("STEP: stage", "uses: actions/attest@", "STEP: upload")]
        self.assertEqual(order, sorted(order), "stage, attest, upload")
        self.assertRegex(steps, r"uses: actions/attest@[0-9a-f]{40} # v\d+\.\d+\.\d+", "pinned to a commit")
        self.assertIn("subject-checksums: ${{ runner.temp }}/release-kit-stage.sums", steps)
        self.assertIn("if: inputs.attest == 'true'", steps)
        self.assertEqual(steps.count("STAGE: ${{ runner.temp }}/release-kit-stage"), 4, "every bash step, both systems")
        self.assertEqual(steps.count("KEEP: ${{ inputs.keep }}"), 2, "read back while staging, on both systems")


class PrepareWaitsForDescendantsTest(unittest.TestCase):
    """latest builds nothing while a descendant of the newest green commit is still in CI (tasks-desktop ddf0b69 and
    1d48a8d on 2026-11-27: the green run of the older commit built and published while the newer one was in CI).

    pick_target.main() runs against a fake `gh` that answers the API of a branch OLD <- NEW (NEW is the tip); the
    rolling build is at BASE, the parent of OLD."""

    BASE, OLD, NEW = "b" * 40, "0" * 40, "1" * 40

    def decide(self, new_run: dict | None, *extra: str) -> tuple[str, str]:
        runs = [{"head_sha": self.OLD, "status": "completed", "conclusion": "success",
                 "created_at": "2026-11-27T10:00:00Z"}]
        if new_run:
            runs.insert(0, dict(new_run, head_sha=self.NEW, created_at="2026-11-27T10:01:00Z"))
        calls: list[tuple[str, ...]] = []

        def gh(*args: str) -> str:
            calls.append(args)
            if args[:2] == ("release", "download"):
                return json.dumps({"commit": self.BASE})
            path = args[1]
            if "/commits?" in path:
                return json.dumps([{"sha": c} for c in (self.NEW, self.OLD, self.BASE)])
            if "/actions/workflows/" in path:
                return json.dumps({"workflow_runs": runs})
            if "/compare/" in path:
                return "ahead\n"  # a line of history: every newer commit is a descendant
            raise AssertionError(f"unexpected gh call {args}")

        import pick_target

        out = io.StringIO()
        with unittest.mock.patch.object(pick_target, "gh", gh), unittest.mock.patch("sys.stdout", out):
            code = pick_target.main(["--repo", "Owner/demo", "--channel", "latest", *extra])
        self.assertEqual(code, 0)
        runs_calls = [c for c in calls if "/actions/workflows/" in c[1]]
        self.assertEqual(len(runs_calls), 1, "one request for the CI runs")
        lines = dict(line.split("=", 1) for line in out.getvalue().splitlines())
        return lines["target"], lines["reason"]

    def test_a_descendant_still_in_ci_builds_nothing(self) -> None:
        for status in ("queued", "in_progress", "waiting", "pending"):
            with self.subTest(status=status):
                target, reason = self.decide({"status": status, "conclusion": None})
                self.assertEqual(target, "")
                self.assertIn(f"{self.NEW[:7]}, a descendant of the newest green commit {self.OLD[:7]}", reason)
                self.assertIn("still in CI", reason)

    def test_the_descendant_red_builds_the_older_green_commit(self) -> None:
        # The rolling run that the red CI of NEW starts: nothing stays unbuilt.
        target, reason = self.decide({"status": "completed", "conclusion": "failure"})
        self.assertEqual(target, self.OLD, reason)

    def test_the_descendant_green_builds_the_descendant(self) -> None:
        target, reason = self.decide({"status": "completed", "conclusion": "success"})
        self.assertEqual(target, self.NEW, reason)

    def test_no_descendant_in_ci_builds_the_green_commit(self) -> None:
        target, reason = self.decide(None)
        self.assertEqual(target, self.OLD, reason)

    def test_build_every_green_does_not_wait(self) -> None:
        target, reason = self.decide({"status": "in_progress", "conclusion": None}, "--build-every-green")
        self.assertEqual(target, self.OLD, reason)

    def test_the_run_that_started_this_one_counts_as_completed(self) -> None:
        # The list of runs still shows NEW in progress a moment after its CI ended: the event says otherwise.
        lagging = {"status": "in_progress", "conclusion": None}
        target, reason = self.decide(lagging, "--finished", self.NEW, "--finished-conclusion", "success")
        self.assertEqual(target, self.NEW, reason)
        target, reason = self.decide(lagging, "--finished", self.NEW, "--finished-conclusion", "failure")
        self.assertEqual(target, self.OLD, reason)

    def test_a_commit_named_by_hand_does_not_wait(self) -> None:
        target, reason = self.decide({"status": "in_progress", "conclusion": None}, "--requested", self.OLD)
        self.assertEqual(target, self.OLD, reason)


@unittest.skipUnless(BASH_EXE, "needs a POSIX shell (Git Bash on Windows)")
class PrepareShTest(unittest.TestCase):
    """prepare.sh hands the input wait-for-descendants on to pick_target.py (a fake PYTHON logs its arguments)."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.args = self.tmp / "args"
        self.python = self.tmp / "python"
        self.python.write_text('#!/bin/sh\nprintf "%s\\n" "$@" > "$ARGS_LOG"\necho target=\necho reason=fake\n',
                               encoding="utf-8", newline="\n")
        self.python.chmod(0o755)

    def prepare(self, **env: str) -> subprocess.CompletedProcess[str]:
        full = dict(os.environ, GH_TOKEN="t", BRANCH="main", GITHUB_REPOSITORY="Owner/demo",
                    GITHUB_OUTPUT=(self.tmp / "out").as_posix(), KIT=KIT.as_posix(),
                    PYTHON=self.python.as_posix(), ARGS_LOG=self.args.as_posix())
        full.update(env)
        return subprocess.run([BASH_EXE, (KIT / "prepare.sh").as_posix()], capture_output=True, text=True, env=full,
                              **HIDDEN)

    def passed(self) -> list[str]:
        return self.args.read_text(encoding="utf-8").splitlines()

    def build(self, **env: str) -> tuple[subprocess.CompletedProcess[str], list[str]]:
        """A run that picks a commit to build, against the fake gh of the publish tests."""
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir()
        gh = bin_dir / "gh"
        gh.write_text(FAKE_GH, encoding="utf-8", newline="\n")
        gh.chmod(0o755)
        self.python.write_text("#!/bin/sh\necho target=%s\necho reason=fake\n" % ("a" * 40),
                               encoding="utf-8", newline="\n")
        log = self.tmp / "gh.log"
        path = f"{bin_dir}{os.pathsep}{os.environ['PATH']}"
        if WINDOWS:
            path = "/" + bin_dir.as_posix().replace(":", "", 1) + ":" + "/usr/bin:/bin:" + os.environ["PATH"]
        res = self.prepare(PATH=path, GH_LOG=log.as_posix(), GH_WAIT="0", **env)
        return res, log.read_text().splitlines() if log.exists() else []

    def creates(self, calls: list[str]) -> int:
        return sum(call.startswith("gh release create ") for call in calls)

    def test_a_failed_question_about_the_channel_is_asked_again(self) -> None:
        res, calls = self.build(GH_FAIL_VIEWS="1")
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
        self.assertEqual(self.creates(calls), 0, calls)
        self.assertIn("HTTP 504", res.stderr)

    def test_a_question_that_keeps_failing_creates_nothing(self) -> None:
        res, calls = self.build(GH_FAIL_VIEWS="9", GH_VIEW_MESSAGE="HTTP 401: Bad credentials")
        self.assertNotEqual(res.returncode, 0)
        self.assertEqual(self.creates(calls), 0, calls)
        self.assertIn("Bad credentials", res.stderr)

    def test_a_channel_without_a_release_gets_one(self) -> None:
        res, calls = self.build(GH_NO_RELEASE="1")
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
        self.assertEqual(self.creates(calls), 1, calls)

    def test_waits_by_default(self) -> None:
        res = self.prepare()
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
        self.assertNotIn("--build-every-green", self.passed())
        self.assertIn("current=false", (self.tmp / "out").read_text(encoding="utf-8"))

    def test_false_builds_every_green(self) -> None:
        res = self.prepare(WAIT_FOR_DESCENDANTS="false")
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
        self.assertIn("--build-every-green", self.passed())

    def test_another_value_stops(self) -> None:
        res = self.prepare(WAIT_FOR_DESCENDANTS="no")
        self.assertEqual(res.returncode, 1)
        self.assertIn("wait-for-descendants must be true or false", res.stdout)
        self.assertFalse(self.args.exists(), "pick_target.py is not asked")

    def finished_arg(self) -> str:
        args = self.passed()
        return args[args.index("--finished") + 1]

    def test_the_ci_run_that_started_it_is_passed_on(self) -> None:
        sha = "c" * 40
        event = dict(FINISHED_SHA=sha, FINISHED_CONCLUSION="success", FINISHED_WORKFLOW=".github/workflows/ci.yml",
                     FINISHED_EVENT="push", FINISHED_BRANCH="main")
        self.assertEqual(self.prepare(**event).returncode, 0)
        self.assertEqual(self.finished_arg(), sha)
        self.assertIn("success", self.passed())
        for key, other in (("FINISHED_EVENT", "pull_request"), ("FINISHED_BRANCH", "feature"),
                           ("FINISHED_WORKFLOW", ".github/workflows/web.yml")):
            with self.subTest(key=key):
                self.assertEqual(self.prepare(**dict(event, **{key: other})).returncode, 0)
                self.assertEqual(self.finished_arg(), "", f"{key}={other} is not the CI run of the branch")

    def test_by_hand_no_run_is_passed_on(self) -> None:
        self.assertEqual(self.prepare().returncode, 0)
        self.assertEqual(self.finished_arg(), "")

    def test_the_action_passes_the_input_in_both_steps(self) -> None:
        text = (KIT / "prepare" / "action.yml").read_text(encoding="utf-8")
        self.assertIn("  wait-for-descendants:\n", text)
        self.assertEqual(text.count("WAIT_FOR_DESCENDANTS: ${{ inputs.wait-for-descendants }}"), 2)
        for line in ("FINISHED_SHA: ${{ github.event.workflow_run.head_sha }}",
                     "FINISHED_CONCLUSION: ${{ github.event.workflow_run.conclusion }}",
                     "FINISHED_WORKFLOW: ${{ github.event.workflow_run.path }}",
                     "FINISHED_EVENT: ${{ github.event.workflow_run.event }}",
                     "FINISHED_BRANCH: ${{ github.event.workflow_run.head_branch }}"):
            self.assertEqual(text.count(line), 2, line)


class NoConsoleWindowTest(unittest.TestCase):
    """The tests start no console window on a self-hosted Windows runner (they stole the focus 42 times in one run)."""

    def test_every_subprocess_call_gets_the_hidden_console(self) -> None:
        import ast

        tree = ast.parse(Path(__file__).read_text(encoding="utf-8"))
        bare = []
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
                continue
            target = node.func.value
            if not (isinstance(target, ast.Name) and target.id == "subprocess" and node.func.attr in ("run", "Popen")):
                continue
            if not any(k.arg is None and isinstance(k.value, ast.Name) and k.value.id == "HIDDEN" for k in node.keywords):
                bare.append(node.lineno)
        self.assertEqual(bare, [], "subprocess calls without **HIDDEN (a console window on the runner)")

    def test_install_ps1_starts_the_setup_without_a_new_console(self) -> None:
        # The silent start shares the console. The start with the wizard is for a person at a desk and opens what a
        # double click opens; it never runs in a job: GITHUB_ACTIONS (set on every runner) means silent.
        text = (KIT / "scripts" / "install.ps1").read_text(encoding="utf-8")
        starts = [line.strip() for line in text.splitlines() if "Start-Process" in line and not line.strip().startswith("#")]
        self.assertTrue(starts, "install.ps1 starts the setup with Start-Process")
        for line in starts:
            if line == "try { $proc = Start-Process @start }":
                continue
            self.assertIn("-NoNewWindow", line, "a console setup would open a window of its own")
        self.assertIn("$env:GITHUB_ACTIONS -ceq 'true'", text)

    def test_hidden_is_create_no_window_on_windows(self) -> None:
        if sys.platform == "win32":
            self.assertEqual(HIDDEN, {"creationflags": subprocess.CREATE_NO_WINDOW})
        else:
            self.assertEqual(HIDDEN, {})


if __name__ == "__main__":
    unittest.main()
