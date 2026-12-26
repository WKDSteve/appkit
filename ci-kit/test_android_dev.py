"""android_dev.py against stand-ins for git, gh and the Android tools: nothing leaves the machine, no key exists."""

import base64
import json
import tempfile
import types
import unittest
from pathlib import Path

import android_dev as ad

A, B = "a" * 40, "b" * 40
CERT = "c" * 64


class Stand:
    """Answers git and gh. `ancestors` holds the (older, newer) pairs that are true."""

    def __init__(self, record=None, assets=None, ancestors=(), changed=True, view_error=None, green=True, status="ahead"):
        self.record, self.ancestors, self.changed = record, set(ancestors), changed
        self.assets = assets if assets is not None else (["android.json"] if record else [])
        self.view_error, self.green, self.status, self.calls = view_error, green, status, []

    def __call__(self, args, stdin=None, check=True):
        self.calls.append(args)
        code, out, err = 0, "", ""
        if args[:3] == ["gh", "release", "view"]:
            if self.view_error:
                code, err = 1, self.view_error
            else:
                out = json.dumps({"assets": [{"name": n} for n in self.assets]})
        elif args[:3] == ["gh", "release", "download"]:
            out = self.record if isinstance(self.record, str) else json.dumps(self.record)
        elif args[:3] == ["gh", "run", "list"]:
            out = json.dumps([{"conclusion": "success" if self.green else "failure"}])
        elif args[:2] == ["gh", "api"]:
            out = self.status + "\n"
        elif args[:2] == ["git", "rev-parse"]:
            out = "false\n" if "--is-shallow-repository" in args else B + "\n"
        elif args[:2] == ["git", "rev-list"]:
            out = "400\n"
        elif args[:2] == ["git", "merge-base"]:
            code = 0 if args[4] == "origin/main" or (args[3], args[4]) in self.ancestors else 1
        elif args[:2] == ["git", "diff"]:
            code = 1 if self.changed else 0
        if check and code:
            raise ad.Refused(err)
        return code, out, err


RUN = {
    "GITHUB_REPOSITORY": "o/app", "GITHUB_EVENT_NAME": "workflow_run", "RUN_CONCLUSION": "success",
    "RUN_EVENT": "push", "RUN_BRANCH": "main", "RUN_REPOSITORY": "o/app", "RUN_SHA": B,
}
NOT_FOUND = "release not found"


class Decide(unittest.TestCase):
    def test_nothing_published(self):
        got = ad.decide(RUN, ["mobile"], "app", runner=Stand(view_error=NOT_FOUND))
        self.assertEqual((got["build"], got["version_code"], got["sha"]), (True, 100400, B))

    def test_only_a_green_push_to_main_of_this_repository(self):
        for key, value in (("RUN_EVENT", "pull_request"), ("RUN_REPOSITORY", "fork/app"), ("RUN_BRANCH", "x"),
                           ("RUN_CONCLUSION", "failure")):
            with self.subTest(key), self.assertRaises(ad.Refused):
                ad.decide({**RUN, key: value}, ["mobile"], "app", runner=Stand(view_error=NOT_FOUND))

    def test_by_hand_needs_green_ci(self):
        env = {"GITHUB_REPOSITORY": "o/app", "GITHUB_EVENT_NAME": "workflow_dispatch", "SHA": B}
        with self.assertRaises(ad.Refused):
            ad.decide(env, ["mobile"], "app", runner=Stand(view_error=NOT_FOUND, green=False))
        self.assertTrue(ad.decide(env, ["mobile"], "app", runner=Stand(view_error=NOT_FOUND))["build"])

    def test_unchanged_app_is_not_built(self):
        stand = Stand({"commit": A, "version_code": 100300}, ancestors=[(A, B)], changed=False)
        self.assertFalse(ad.decide(RUN, ["mobile"], "app", runner=stand)["build"])
        self.assertTrue(ad.decide(RUN, ["mobile"], "app", force=True, runner=stand)["build"])

    def test_never_backwards(self):
        stand = Stand({"commit": A, "version_code": 100300})  # A is no ancestor of B
        self.assertFalse(ad.decide(RUN, ["mobile"], "app", force=True, runner=stand)["build"])
        higher = Stand({"commit": A, "version_code": 999999}, ancestors=[(A, B)])
        with self.assertRaises(ad.Refused):
            ad.decide(RUN, ["mobile"], "app", runner=higher)

    def test_unreadable_is_no_permission(self):
        for stand in (Stand(view_error="HTTP 502"), Stand("not json", assets=["android.json"])):
            with self.assertRaises(ad.Refused):
                ad.decide(RUN, ["mobile"], "app", runner=stand)

    def test_a_broken_upload_says_its_commit_by_the_name(self):
        stand = Stand(assets=["app-aaaaaaa.apk"])
        self.assertEqual(ad.published("o/app", "app", stand)["commits"], ["aaaaaaa"])


class Tools:
    """aapt2, zipalign and apksigner."""

    def __init__(self, app="io.x", code=100400, cert=CERT, debuggable=False):
        self.app, self.code, self.cert, self.debuggable, self.calls = app, code, cert, debuggable, []
        self.stdin = None

    def __call__(self, args, stdin=None, check=True):
        tool = Path(args[0]).name
        self.calls.append((tool, args[1]))
        out = ""
        if tool == "aapt2":
            out = f"package: name='{self.app}' versionCode='{self.code}' versionName='0.1.0'\n"
            out += "application-debuggable\n" if self.debuggable else ""
        elif tool == "zipalign":
            Path(args[-1]).write_bytes(Path(args[-2]).read_bytes())
        elif args[1] == "sign":
            self.stdin = stdin
            Path(args[args.index("--out") + 1]).write_bytes(b"signed")
        else:
            out = f"Signer #1 certificate SHA-256 digest: {self.cert}\n"
        return 0, out, ""


class Sign(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        (root / "in").mkdir()
        (root / "in" / "whatever-name.apk").write_bytes(b"unsigned")
        tools = root / "sdk" / "build-tools" / "37.0.0"
        tools.mkdir(parents=True)
        (tools / "apksigner").write_bytes(b"")
        self.root = root
        self.env = {
            "ANDROID_HOME": str(root / "sdk"), "RUNNER_TEMP": str(root),
            "KEYSTORE_BASE64": base64.b64encode(b"key").decode(), "KEYSTORE_PASSWORD": "secret-word\n",
        }
        self.options = types.SimpleNamespace(
            input=str(root / "in"), output=str(root / "out"), prefix="app", schema="app-android-dev/1",
            app_id="io.x", sha=B, cert_sha256=":".join(["CC"] * 32), version_code=100400, alias="a", min_sdk=24,
        )

    def test_signs_and_records(self):
        tools = Tools()
        record = ad.sign(self.options, self.env, tools)
        self.assertEqual(record["apk"], "app-bbbbbbb.apk")
        self.assertEqual((record["version_code"], record["certificate_sha256"]), (100400, CERT))
        self.assertEqual(tools.stdin, "secret-word\n")
        sums = (self.root / "out" / "SHA256SUMS-android").read_text()
        self.assertIn(record["apk_sha256"] + "  app-bbbbbbb.apk", sums)
        self.assertEqual(list(self.root.glob("tmp*")), [], "the key is gone")

    def test_another_app_number_or_a_debug_build_never_meets_the_key(self):
        for tools in (Tools(app="io.evil"), Tools(code=7), Tools(debuggable=True)):
            with self.assertRaises(ad.Refused):
                ad.sign(self.options, self.env, tools)
            self.assertNotIn(("apksigner", "sign"), tools.calls)

    def test_wrong_certificate_leaves_nothing(self):
        with self.assertRaises(ad.Refused):
            ad.sign(self.options, self.env, Tools(cert="d" * 64))
        self.assertEqual(list((self.root / "out").glob("*")), [])

    def test_without_key_or_pin(self):
        for env, cert in (({**self.env, "KEYSTORE_BASE64": ""}, CERT), (self.env, "")):
            self.options.cert_sha256 = cert
            with self.assertRaises(ad.Refused):
                ad.sign(self.options, env, Tools())


class Publish(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        out = Path(self.temp.name)
        (out / "app-bbbbbbb.apk").write_bytes(b"signed")
        record = {"apk": "app-bbbbbbb.apk", "commit": B, "version_code": 100400,
                  "apk_sha256": ad.digest(out / "app-bbbbbbb.apk")}
        (out / "android.json").write_text(json.dumps(record))
        (out / "SHA256SUMS-android").write_text("x")
        self.options = types.SimpleNamespace(input=str(out), prefix="app")

    def test_replaces_and_removes_the_older_package(self):
        stand = Stand({"commit": A, "version_code": 100300}, assets=["android.json", "app-aaaaaaa.apk", "other.txt"])
        ad.publish(self.options, "o/app", stand)
        removed = [c[4] for c in stand.calls if c[:3] == ["gh", "release", "delete-asset"]]
        self.assertEqual(removed, ["app-aaaaaaa.apk"])

    def test_never_over_a_newer_one(self):
        for stand in (Stand({"commit": A}, status="behind"), Stand({"commit": A, "version_code": 100500})):
            with self.assertRaises(ad.Refused):
                ad.publish(self.options, "o/app", stand)
            self.assertFalse([c for c in stand.calls if c[:3] == ["gh", "release", "upload"]])

    def test_a_first_release_is_made(self):
        stand = Stand(view_error=NOT_FOUND)
        ad.publish(self.options, "o/app", stand)
        self.assertTrue([c for c in stand.calls if c[:3] == ["gh", "release", "create"]])


if __name__ == "__main__":
    unittest.main()
