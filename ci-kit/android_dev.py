#!/usr/bin/env python3
"""The development build of an app's Android package, published on the pre-release `android-dev`.

Three of the four jobs of the workflow call a subcommand (the build is an action of its own):

    decide    which commit, whether anything that lands in the app changed, which version code
    sign      one unsigned package in, the signed package, android.json and SHA256SUMS-android out
    publish   the three files onto the pre-release, only forward, the older packages removed

The rules are those of the app's scripts/android-sign-and-upload.ps1: only a commit of main with a green CI,
a published build is never replaced by an older one, and when what is published cannot be read nothing is replaced.

`sign` is the job that holds the key. It reads the package and nothing else of the app: no checkout, no script of the
repository, no name taken from the package.

Exit 0: done, or nothing to do. 1: refused, with the reason. 2: it could not run.
"""

from __future__ import annotations

import argparse
import base64
import datetime
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

# The version code of the first commit is one more than this: above the 1000 that Tauri makes of version 0.1.0. The
# app's own script counts the same way, so a build from a terminal and one from here fit into one sequence.
VERSION_CODE_BASE = 100000
TAG = "android-dev"
SHA = re.compile(r"^[0-9a-f]{40}$")


class Refused(Exception):
    pass


def run(args, stdin=None, check=True):
    """(exit code, stdout, stderr). `check` turns a failure into a refusal that names the command."""
    done = subprocess.run(args, input=stdin, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if check and done.returncode != 0:
        raise Refused(f"'{Path(args[0]).name} {args[1] if len(args) > 1 else ''}' failed: {done.stderr.strip()[:400]}")
    return done.returncode, done.stdout, done.stderr


def apk_pattern(prefix):
    return re.compile(re.escape(prefix) + r"-([0-9a-f]{7,40})\.apk$")


def published(repo, prefix, runner=run):
    """What is up: {"commits": [...], "version_code": int|None, "assets": [...]}; None when nothing is."""
    code, out, err = runner(["gh", "release", "view", TAG, "--repo", repo, "--json", "assets"], check=False)
    if code != 0:
        if "release not found" in err:
            return None
        raise Refused(f"what is published on {TAG} cannot be read, so nothing is replaced: {err.strip()[:300]}")
    assets = [asset["name"] for asset in json.loads(out)["assets"]]
    commits, version_code = [], None
    if "android.json" in assets:
        text = runner(["gh", "release", "download", TAG, "--repo", repo, "--pattern", "android.json", "--output", "-"])[1]
        try:
            record = json.loads(text)
            commits = [record["commit"]]
            version_code = record.get("version_code")
        except (ValueError, KeyError, TypeError, AttributeError):
            raise Refused("the published android.json names no commit, so nothing is replaced") from None
    else:
        # an upload that broke off: the names of the packages say their commits
        commits = [m.group(1) for m in (apk_pattern(prefix).match(name) for name in assets) if m]
    if any(not isinstance(c, str) or not re.match(r"^[0-9a-f]{7,40}$", c) for c in commits):
        raise Refused("the published build names no commit, so nothing is replaced")
    return {"commits": commits, "version_code": version_code, "assets": assets}


# ── decide ────────────────────────────────────────────────────────────────────


def target_commit(env, runner=run):
    """The commit to build. A finished CI run of a push to main names it; a start by hand names it or takes the tip."""
    repo = env["GITHUB_REPOSITORY"]
    if env.get("GITHUB_EVENT_NAME") == "workflow_run":
        if (
            env.get("RUN_CONCLUSION") != "success"
            or env.get("RUN_EVENT") != "push"
            or env.get("RUN_BRANCH") != "main"
            or env.get("RUN_REPOSITORY") != repo
        ):
            raise Refused("only the green CI run of a push to main of this repository builds")
        sha = env.get("RUN_SHA", "")
    else:
        sha = env.get("SHA", "").strip() or runner(["git", "rev-parse", "origin/main"])[1].strip()
        if not SHA.match(sha):
            raise Refused("name the commit by its full 40-digit SHA")
        out = runner(
            ["gh", "run", "list", "-R", repo, "--commit", sha, "--workflow", env.get("CI_WORKFLOW", "ci"),
             "--branch", "main", "--event", "push", "--json", "conclusion"]
        )[1]
        if not any(item.get("conclusion") == "success" for item in json.loads(out or "[]")):
            raise Refused(f"the CI of {sha[:7]} is not green: only a green commit of main is published")
    if not SHA.match(sha):
        raise Refused("the run names no commit")
    if runner(["git", "merge-base", "--is-ancestor", sha, "origin/main"], check=False)[0] != 0:
        raise Refused(f"{sha[:7]} is not on main")
    return sha


def decide(env, paths, prefix, force=False, runner=run):
    """{"build": bool, "sha": str, "version_code": int, "reason": str}"""
    if runner(["git", "rev-parse", "--is-shallow-repository"])[1].strip() != "false":
        raise Refused("this clone is shallow, so the commits cannot be counted: check out with fetch-depth 0")
    sha = target_commit(env, runner)
    version_code = VERSION_CODE_BASE + int(runner(["git", "rev-list", "--count", sha])[1])
    answer = {"build": False, "sha": sha, "version_code": version_code}
    there = published(env["GITHUB_REPOSITORY"], prefix, runner)
    if there is None or not there["commits"]:
        return {**answer, "build": True, "reason": "nothing is published yet"}
    for commit in there["commits"]:
        if runner(["git", "merge-base", "--is-ancestor", commit, sha], check=False)[0] != 0:
            # a run that finishes late, or a rewritten history: never backwards
            return {**answer, "reason": f"published is {commit[:7]}, which {sha[:7]} does not descend from"}
    if there["version_code"] is not None and there["version_code"] > version_code:
        raise Refused(f"published is version code {there['version_code']}, this one is {version_code}")
    if force:
        return {**answer, "build": True, "reason": "asked for by hand"}
    last = there["commits"][0]
    if runner(["git", "diff", "--quiet", last, sha, "--", *paths], check=False)[0] == 0:
        return {**answer, "reason": f"nothing that lands in the app changed since {last[:7]}"}
    return {**answer, "build": True, "reason": f"the app changed since {last[:7]}"}


# ── sign ──────────────────────────────────────────────────────────────────────


def newest_build_tools(android_home):
    found = [p for p in (Path(android_home) / "build-tools").iterdir() if (p / "apksigner").exists()]
    if not found:
        raise Refused("no Android build-tools with apksigner")
    return max(found, key=lambda p: [int(n) for n in re.findall(r"\d+", p.name)])


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def normal_fingerprint(text):
    value = re.sub(r"[:\s]", "", text or "").lower()
    if not re.match(r"^[0-9a-f]{64}$", value):
        raise Refused("no pinned certificate: the variable ANDROID_DEV_CERT_SHA256 of the environment is not a SHA-256")
    return value


def sign(options, env, runner=run):
    expected = normal_fingerprint(options.cert_sha256)
    keystore = env.get("KEYSTORE_BASE64", "").strip()
    password = env.get("KEYSTORE_PASSWORD", "").rstrip("\r\n")
    if not keystore or not password:
        raise Refused("the environment has no keystore or no password (run new-android-dev-key.ps1 once)")
    if not SHA.match(options.sha):
        raise Refused("no full commit SHA")
    apks = sorted(Path(options.input).glob("*.apk"))
    if len(apks) != 1:
        raise Refused(f"expected one unsigned package, found {len(apks)}")
    tools = newest_build_tools(env["ANDROID_HOME"])

    # What the package says of itself, before the key is touched: another app or number is not signed.
    badging = runner([str(tools / "aapt2"), "dump", "badging", str(apks[0])])[1]
    found = re.search(r"^package: name='([^']*)' versionCode='(\d+)' versionName='([^']*)'", badging, re.M)
    if not found:
        raise Refused("the package has no readable name and version")
    app, code, name = found.groups()
    if app != options.app_id:
        raise Refused(f"the package is {app!r}, not {options.app_id!r}")
    if int(code) != options.version_code:
        raise Refused(f"the package carries version code {code}, expected {options.version_code}")
    if re.search(r"^application-debuggable", badging, re.M):
        raise Refused("the package is debuggable")

    out = Path(options.output)
    out.mkdir(parents=True, exist_ok=True)
    signed = out / f"{options.prefix}-{options.sha[:7]}.apk"
    with tempfile.TemporaryDirectory(dir=env.get("RUNNER_TEMP") or None) as temp:
        aligned = Path(temp) / "aligned.apk"
        key = Path(temp) / "key.p12"
        runner([str(tools / "zipalign"), "-f", "-p", "4", str(apks[0]), str(aligned)])
        try:
            key.write_bytes(base64.b64decode("".join(keystore.split()), validate=True))
        except ValueError:
            raise Refused("the keystore secret is no base64") from None
        # the password goes through stdin: not through the command line or a file
        runner(
            [str(tools / "apksigner"), "sign", "--ks", str(key), "--ks-key-alias", options.alias, "--ks-pass", "stdin",
             "--min-sdk-version", str(options.min_sdk), "--v4-signing-enabled", "false", "--out", str(signed),
             str(aligned)],
            stdin=password + "\n",
        )
    certs = runner(
        [str(tools / "apksigner"), "verify", "--min-sdk-version", str(options.min_sdk), "--print-certs", str(signed)]
    )[1]
    digests = {d.lower() for d in re.findall(r"certificate SHA-256 digest:\s*([0-9a-fA-F]+)", certs)}
    if digests != {expected}:
        signed.unlink(missing_ok=True)
        raise Refused(f"signed with {', '.join(sorted(digests)) or 'nothing'}, not with the pinned certificate")

    record = {
        "schema": options.schema,
        "commit": options.sha,
        "apk": signed.name,
        "apk_sha256": digest(signed),
        "apk_bytes": signed.stat().st_size,
        "certificate_sha256": expected,
        "built_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "version_code": int(code),
    }
    if name:
        record["version_name"] = name
    info = out / "android.json"
    info.write_text(json.dumps(record, indent=4) + "\n", encoding="utf-8", newline="\n")
    sums = f"{record['apk_sha256']}  {signed.name}\n{digest(info)}  android.json\n"
    (out / "SHA256SUMS-android").write_text(sums, encoding="utf-8", newline="\n")
    return record


# ── publish ───────────────────────────────────────────────────────────────────

NOTES = (
    "Development build of the Android app, built and signed by GitHub from a green commit of main, with a development "
    "key that is not the key of a release. The commit and the checksums are in android.json."
)


def publish(options, repo, runner=run):
    out = Path(options.input)
    record = json.loads((out / "android.json").read_text(encoding="utf-8"))
    name, sha = record["apk"], record["commit"]
    match = apk_pattern(options.prefix).match(name)
    if not match or not SHA.match(sha) or match.group(1) != sha[:7]:
        raise Refused("android.json and the package name do not fit together")
    if digest(out / name) != record["apk_sha256"]:
        raise Refused("the package is not the one android.json names")

    there = published(repo, options.prefix, runner)
    for commit in (there or {}).get("commits", []):
        status = runner(["gh", "api", f"repos/{repo}/compare/{commit}...{sha}", "--jq", ".status"])[1].strip()
        if status not in ("ahead", "identical"):
            raise Refused(f"published is {commit[:7]} ({status}): nothing is replaced by an older one")
    if there and (there["version_code"] or 0) > record["version_code"]:
        raise Refused(f"published is version code {there['version_code']}: nothing is replaced by an older one")

    if there is None:
        runner(["gh", "release", "create", TAG, "--repo", repo, "--prerelease", "--latest=false",
                "--title", "Android development build", "--notes", NOTES])
    else:
        runner(["gh", "release", "edit", TAG, "--repo", repo, "--prerelease", "--latest=false", "--notes", NOTES])
    files = [str(out / name), str(out / "android.json"), str(out / "SHA256SUMS-android")]
    runner(["gh", "release", "upload", TAG, *files, "--repo", repo, "--clobber"])
    for old in (there or {}).get("assets", []):
        if old != name and apk_pattern(options.prefix).match(old):
            runner(["gh", "release", "delete-asset", TAG, old, "--repo", repo, "--yes"])
    return name


# ── command line ──────────────────────────────────────────────────────────────


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    d = sub.add_parser("decide")
    d.add_argument("--paths", required=True, help="what lands in the app, separated by blanks")
    d.add_argument("--prefix", required=True)
    d.add_argument("--force", action="store_true")
    s = sub.add_parser("sign")
    for name in ("--input", "--output", "--prefix", "--schema", "--app-id", "--sha", "--cert-sha256"):
        s.add_argument(name, required=True)
    s.add_argument("--version-code", type=int, required=True)
    s.add_argument("--alias", default="android-dev-ci")
    s.add_argument("--min-sdk", type=int, default=24)
    p = sub.add_parser("publish")
    p.add_argument("--input", required=True)
    p.add_argument("--prefix", required=True)
    options = parser.parse_args(argv)
    try:
        if options.command == "decide":
            answer = decide(os.environ, options.paths.split(), options.prefix, options.force)
            print(f"android-dev: {'build' if answer['build'] else 'nothing to do'}: {answer['reason']}")
            with open(os.environ.get("GITHUB_OUTPUT", os.devnull), "a", encoding="utf-8") as out:
                out.write(f"build={str(answer['build']).lower()}\n")
                out.write(f"sha={answer['sha']}\nversion-code={answer['version_code']}\n")
        elif options.command == "sign":
            record = sign(options, os.environ)
            print(f"android-dev: signed {record['apk']}, version code {record['version_code']}")
        else:
            print(f"android-dev: published {publish(options, os.environ['GITHUB_REPOSITORY'])}")
    except Refused as why:
        print(f"android-dev: {why}", file=sys.stderr)
        return 1
    except (OSError, KeyError, ValueError) as why:
        print(f"android-dev: {type(why).__name__}: {why}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
