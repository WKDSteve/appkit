"""Tests of the CI workflow itself: `python -m unittest discover tools`."""

import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

WORKFLOW = pathlib.Path(__file__).resolve().parent.parent / ".github" / "workflows" / "ci.yml"
MACOS_WORKFLOW = WORKFLOW.with_name("ci-macos.yml")


def steps(text):
    """The `- ` steps of the workflow as blocks of lines, each with its indentation."""
    blocks, current, indent = [], [], None
    for line in text.splitlines():
        match = re.match(r"^(\s*)- ", line)
        if match and (indent is None or len(match.group(1)) <= indent):
            if current:
                blocks.append("\n".join(current))
            current, indent = [line], len(match.group(1))
        elif current:
            if line.strip() and len(line) - len(line.lstrip()) <= (indent or 0) and not line.lstrip().startswith("#"):
                blocks.append("\n".join(current))
                current, indent = [], None
            else:
                current.append(line)
    if current:
        blocks.append("\n".join(current))
    return blocks


class PnpmInstallSaysWhereItStopped(unittest.TestCase):
    """An install of pnpm on the self-hosted runner twice ended with exit code 1 and no message (runs 45708835457
    and 46044602286). Each install step writes every line as it comes and says its exit code, in PowerShell, whose
    syntax the lines are."""

    def installs(self):
        found = [
            block
            for block in steps(WORKFLOW.read_text(encoding="utf-8"))
            if re.search(r"^\s*(- )?(run: \|?\s*)?.*pnpm\b.*\binstall\b", block, re.M)
            and "run:" in block
        ]
        self.assertGreaterEqual(len(found), 2, "the install steps of ui-kit and web-kit")
        return found

    def test_every_install_writes_each_line_and_says_its_exit_code(self):
        for block in self.installs():
            with self.subTest(block=block.splitlines()[0]):
                self.assertIn("--reporter=append-only", block)
                self.assertIn("$code = $LASTEXITCODE", block)
                self.assertIn("pnpm install ended with exit code $code", block)
                self.assertIn("exit $code", block)
                self.assertRegex(block, r"shell: pwsh\b")

    def test_the_check_sees_an_install_without_it(self):
        bare = "steps:\n  - run: pnpm install --frozen-lockfile\n  - run: pnpm test\n"
        blocks = [b for b in steps(bare) if "install" in b]
        self.assertEqual(len(blocks), 1)
        self.assertNotIn("--reporter=append-only", blocks[0])



LEAN_CHECKOUT = r"""      - name: Checkout
        working-directory: .
        shell: {shell}
        run: |
          [ -d .git ] || {{ git init -q && git remote add origin "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY"; }}
          git -c protocol.version=2 fetch -q --no-tags --depth 1 origin "$GITHUB_SHA"
          git checkout -q --force --detach FETCH_HEAD
          git clean -ffdxq -e target/
"""


def head_shell(text):
    """The shell of `defaults.run` at the head of the workflow, or None."""
    match = re.search(r"(?m)^defaults:\n  run:\n    shell: (.+)$", text.replace("\r\n", "\n"))
    return match.group(1).strip() if match else None


def lean_checkout(text):
    """The lean checkout step, in the shell the head of the workflow names."""
    return LEAN_CHECKOUT.format(shell=head_shell(text))


def jobs(text):
    """The jobs of the workflow: name -> its lines below `jobs:`."""
    body = text.replace("\r\n", "\n").split("\njobs:\n", 1)[1]
    found = {}
    for block in re.split(r"(?m)^(?=  [a-z][a-z0-9-]*:\n)", body):
        match = re.match(r"  ([a-z][a-z0-9-]*):\n", block)
        if match:
            found[match.group(1)] = block
    return found


def checkout_findings(text):
    """What breaks the rule of the head of ci.yml: a self-hosted job checks out with the lean steps, first and
    alike, never with actions/checkout; a hosted job keeps actions/checkout. A job's own `defaults.run` names its
    shell: it replaces the one of the head, and a step without `shell:` would run in PowerShell on Windows."""
    findings = []
    if head_shell(text) is None:
        findings.append("the head of the workflow names no shell in defaults.run")
    lean = lean_checkout(text)
    for name, block in jobs(text).items():
        own = re.search(r"(?m)^    defaults:\n      run:\n((?:        .*\n)+)", block)
        if own and not re.search(r"(?m)^        shell: ", own.group(1)):
            findings.append(f"{name}: its defaults.run names no shell")
        if "runs-on: [self-hosted, windows]" in block:
            if "actions/checkout" in block:
                findings.append(f"{name}: actions/checkout on the self-hosted runner")
            first = block.split("    steps:\n", 1)[-1]
            first = re.sub(r"(?m)^\s*#.*\n", "", first)
            if not first.startswith(lean):
                findings.append(f"{name}: its first step is not the lean checkout")
        elif "actions/checkout@" not in block:
            findings.append(f"{name}: a hosted job without actions/checkout")
    return findings


class SelfHostedJobsCheckOutLean(unittest.TestCase):
    """actions/checkout took 30 to 131 s on the busy self-hosted runner (run 48512886997: six `git submodule` calls
    in a repository without submodules); the jobs there check out with four git calls of their own."""

    def test_every_self_hosted_job_checks_out_lean_first_and_alike(self):
        text = WORKFLOW.read_text(encoding="utf-8")
        self.assertEqual(checkout_findings(text), [])
        self.assertGreater(sum("runs-on: [self-hosted, windows]" in b for b in jobs(text).values()), 0)

    def test_the_check_sees_actions_checkout_and_a_changed_or_missing_lean_step(self):
        text = WORKFLOW.read_text(encoding="utf-8").replace("\r\n", "\n")
        name = next(n for n, b in jobs(text).items() if "runs-on: [self-hosted, windows]" in b)
        block = jobs(text)[name]
        with_action = block.replace(
            lean_checkout(text),
            "      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6.1.0 (node24)\n",
        )
        self.assertIn(f"{name}: actions/checkout on the self-hosted runner", checkout_findings(text.replace(block, with_action)))
        changed = block.replace("--depth 1 origin", "--depth 2 origin")
        self.assertEqual(checkout_findings(text.replace(block, changed)), [f"{name}: its first step is not the lean checkout"])
        hosted = next(n for n, b in jobs(text).items() if "runs-on: [self-hosted, windows]" not in b)
        hosted_block = jobs(text)[hosted]
        without = re.sub(r"(?m)^      - uses: actions/checkout@.*\n(        with:\n          persist-credentials: false\n)?", "", hosted_block)
        self.assertEqual(checkout_findings(text.replace(hosted_block, without)), [f"{hosted}: a hosted job without actions/checkout"])

    def test_the_lean_step_follows_the_shell_of_the_head(self):
        text = WORKFLOW.read_text(encoding="utf-8").replace("\r\n", "\n")
        shell = head_shell(text)
        self.assertIsNotNone(shell)
        other = text.replace(f"    shell: {shell}\n", "    shell: C:\\Git\\bin\\bash.exe -e {0}\n", 1)
        self.assertIn("its first step is not the lean checkout", "\n".join(checkout_findings(other)))
        both = other.replace(f"        shell: {shell}\n", "        shell: C:\\Git\\bin\\bash.exe -e {0}\n")
        self.assertNotIn("its first step is not the lean checkout", "\n".join(checkout_findings(both)))
        headless = text.replace(f"defaults:\n  run:\n    shell: {shell}\n", "")
        self.assertIn("the head of the workflow names no shell in defaults.run", checkout_findings(headless))

    def test_the_check_sees_a_job_default_without_a_shell(self):
        text = WORKFLOW.read_text(encoding="utf-8").replace("\r\n", "\n")
        name, block = next((n, b) for n, b in jobs(text).items() if "    defaults:\n      run:\n" in b)
        bare = re.sub(r"(?m)^(    defaults:\n      run:\n)        shell: .*\n", r"\1", block, count=1)
        if "        working-directory:" not in bare.split("    steps:", 1)[0]:
            bare = bare.replace("    defaults:\n      run:\n", "    defaults:\n      run:\n        working-directory: x\n", 1)
        self.assertIn(f"{name}: its defaults.run names no shell", checkout_findings(text.replace(block, bare)))


class TheCargoTargetsStayBetweenRuns(unittest.TestCase):
    """Emptied in every run, every cargo step on the self-hosted runner built everything again (run 49248120437);
    the lean checkout keeps the two targets and nothing else, and the rust job starts over past 20 GB."""

    def clean_line(self):
        return next(l.strip() for l in lean_checkout(WORKFLOW.read_text(encoding="utf-8")).splitlines() if "git clean" in l)

    def shell(self):
        """The shell of the head as GitHub runs it (split at spaces, `{0}` the script), where it exists; else bash."""
        parts = head_shell(WORKFLOW.read_text(encoding="utf-8")).split()
        if pathlib.Path(parts[0]).is_file():
            return parts
        bash = shutil.which("bash")
        return [bash, "-e", "{0}"] if bash and sys.platform != "win32" else None

    @unittest.skipIf(shutil.which("git") is None, "needs git")
    def test_the_clean_of_the_checkout_keeps_the_targets_and_nothing_else(self):
        # Run in the job's own shell, as the step runs: Git Bash rewrites an argument like `/target/` into a Windows
        # path, and the clean then keeps nothing (run 49290284886), which git called from here never shows.
        shell = self.shell()
        if shell is None:
            self.skipTest("neither the shell of the head nor a POSIX bash")
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder) / "repo"
            root.mkdir()
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            (root / ".gitignore").write_text("/target\n*.log\n", encoding="utf-8")
            kept = [root / "target" / "debug" / "a.rlib", root / "mobile-plugin" / "target" / "debug" / "b.rlib"]
            gone = [root / "junk.txt", root / "build.log", root / "tools" / "__pycache__" / "x.pyc"]
            for path in kept + gone:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("x", encoding="utf-8")
            script = pathlib.Path(folder) / "step.sh"
            script.write_text(self.clean_line() + "\n", encoding="utf-8", newline="\n")
            subprocess.run([str(script) if p == "{0}" else p for p in shell], cwd=root, check=True)
            self.assertEqual([p for p in kept if not p.exists()], [])
            self.assertEqual([p for p in gone if p.exists()], [])

    def test_the_rust_job_bounds_the_targets_before_its_first_cargo_step(self):
        block = jobs(WORKFLOW.read_text(encoding="utf-8"))["rust"]
        cap = block.index("- name: Targets below 20 GB")
        self.assertLess(cap, block.index("cargo --version"))
        step = block[cap:block.index("cargo --version")]
        for target in ("target", "mobile-plugin/target"):
            self.assertIn(f" {target}", step)
        self.assertIn("$((20 * 1024 * 1024))", step)
        self.assertIn('rm -rf "$d"', step)


def without_comments(block):
    return [l for l in block.splitlines() if l.strip() and not l.lstrip().startswith("#")]


def macos_findings(ci, macos):
    """The macOS legs live in ci-macos.yml, so that an outage of hosted Macs does not turn `ci` red, and they are the
    Ubuntu legs of ci.yml with another system, so that a step added there is not missing on the Mac."""
    findings = []
    for name, block in jobs(ci).items():
        if any("macos" in line for line in without_comments(block)):
            findings.append(f"{name}: a macOS job in ci.yml")
    linux = {n: without_comments(b) for n, b in jobs(ci).items() if "os: [ubuntu-latest]" in b}
    mac = {n: without_comments(b) for n, b in jobs(macos).items()}
    if sorted(linux) != sorted(mac):
        findings.append(f"ci-macos.yml has {sorted(mac)}, the Ubuntu legs of ci.yml are {sorted(linux)}")
    for name in sorted(set(linux) & set(mac)):
        if [l.replace("os: [ubuntu-latest]", "os: [macos-latest]") for l in linux[name]] != mac[name]:
            findings.append(f"{name}: the macOS leg differs from the Ubuntu leg")
    return findings


class TheMacLegsAreAWorkflowOfTheirOwn(unittest.TestCase):
    """A job that gets no hosted runner ends its whole run as failed (run 50832982924, `continue-on-error` or not)."""

    def texts(self):
        return tuple(p.read_text(encoding="utf-8").replace("\r\n", "\n") for p in (WORKFLOW, MACOS_WORKFLOW))

    def test_the_mac_legs_are_in_their_own_workflow_and_like_the_linux_legs(self):
        ci, macos = self.texts()
        self.assertEqual(macos_findings(ci, macos), [])
        self.assertEqual(len(jobs(macos)), 2, "rust and release-kit install.sh")

    def test_the_check_sees_a_mac_leg_in_ci_and_a_drifted_or_missing_leg(self):
        ci, macos = self.texts()
        back = ci.replace("os: [ubuntu-latest]", "os: [macos-latest, ubuntu-latest]", 1)
        self.assertIn("rust-other-systems: a macOS job in ci.yml", macos_findings(back, macos))
        drifted = macos.replace("-- -D warnings", "")
        self.assertEqual(macos_findings(ci, drifted), ["rust-other-systems: the macOS leg differs from the Ubuntu leg"])
        short = macos.split("\n  # install.sh on a real Mac", 1)[0]
        self.assertIn("ci-macos.yml has", "\n".join(macos_findings(ci, short)))


if __name__ == "__main__":
    unittest.main()
