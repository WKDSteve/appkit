-- .testing.lua -- the `ci` section of appkit: the pipeline of `testing ci commit` (testing.nvim docs/CI.md, "Native
-- apps") as process steps, taken from .github/workflows/ci.yml, so a commit is checked in a worktree of its own and
-- never in the checkout other sessions work in. appkit has no Lua spec.
--
--   testing ci commit HEAD --base=origin/main --no-wsl -- --cached   the full run before a push (profile `full`)
--   testing ci commit <sha> --quick --no-wsl -- --cached              per commit (profile `quick`)
--
-- Profiles: `fast` = the cheap checks that reach every diff (formatting, the tools' own guards); `quick` = fast, the
-- tests of the tools and what the diff reaches of the pages and of clippy; `full` = quick and the rest of CI (Rust
-- tests of the workspace and of mobile-plugin, the release kit and the CI kit, deny, audit, lock age, the pnpm audit).
--
-- What costs minutes runs through tools/ci-affected.py: it compares the commit with origin/main and runs the command
-- only when a changed file is below one of its paths, else it says so and ends green (nothing the step checks can have
-- changed). Where git cannot say it runs. So a commit that only touches tools/ never builds the Rust workspace.
--
-- Not here, because they need more than the tree: the check of the crates that say rust-version 1.90 with the
-- toolchain 1.90.0 (a `rustup toolchain install` first), the hosted jobs rust and release-kit install.sh on Ubuntu and
-- ci-kit (GitHub's own runners; `testing ci remote` shows them), their macOS legs (workflow ci-macos:
-- `testing ci remote --workflow=ci-macos`).
--
-- A worktree has no `target/` and no `node_modules`: start the run with CARGO_TARGET_DIR set to the target of the main
-- checkout (cargo locks it; mobile-plugin builds into it too, with a lock of its own) and pnpm links from its store
-- (`ui-install`). cargo and node live on Windows, not in WSL2: every run here takes `--no-wsl`.

-- On Windows pnpm is a shell script libuv cannot spawn, so the step starts the pnpm.cmd shim; elsewhere it is `pnpm`.
local windows = package.config:sub(1, 1) == "\\"
local pnpm = windows and "pnpm.cmd" or "pnpm"

-- The paths of the Rust workspace, of mobile-plugin (its own workspace) and of the dependency policy.
local RUST = "crates,Cargo.toml,Cargo.lock,rust-toolchain.toml,rustfmt.toml,schemas,assets"
local MOBILE = "mobile-plugin"
local POLICY =
  "Cargo.lock,deny.toml,lock-age-allow.json,mobile-plugin/Cargo.lock,mobile-plugin/deny.toml"

---A command that runs only when the diff reaches `paths` (tools/ci-affected.py).
---@param paths string comma separated files and folders
---@param command string[]
---@return string[]
local function affected(paths, command)
  local run = { "python", "tools/ci-affected.py", "--paths", paths, "--" }
  for _, word in ipairs(command) do
    run[#run + 1] = word
  end
  return run
end

return {
  ci = {
    default = "full",
    -- Beside the runs of other sessions a build alone takes 10 to 18 min here, and the default of 60 min ended full and
    -- quick runs without a verdict (2026-12-24). `full` has four: the longest time of each step on a loaded machine adds up
    -- to 125 min without the two mobile steps, and a run ended at two hours while mobile-test still compiled. A step that
    -- hangs ends at its own timeout below.
    commit_timeouts = { quick = "2h", full = "4h" },
    profiles = {
      fast = {
        "fmt",
        "mobile-fmt",
        "control-chars",
        "rule-ids",
        "process-starts",
        "color-literals",
        "motion",
        "action-pins",
      },
      quick = {
        "fast",
        "lint-ps1-changed",
        "tools-test",
        "clippy",
        "ui-install",
        "ui-check",
        "ui-test",
        "ui-tools-test",
        "ui-lint-css",
        "ui-lint-legacy",
        "web-test",
        "web-check",
      },
      full = {
        "quick",
        "lint-ps1",
        "rust-test",
        "mobile-clippy",
        "mobile-test",
        "release-kit-test",
        "ci-kit-test",
        "deny",
        "mobile-deny",
        "lock-age",
        "mobile-lock-age",
        "audit",
        "ui-audit",
      },
    },
    steps = {
      -- hygiene: the jobs hygiene of ci.yml
      fmt = { run = { "cargo", "fmt", "--all", "--check" }, timeout = "5m" },
      ["mobile-fmt"] = {
        run = { "cargo", "fmt", "--manifest-path", "mobile-plugin/Cargo.toml", "--check" },
        timeout = "5m",
      },
      ["tools-test"] = { run = { "python", "tools/run-unittests.py", "tools" }, timeout = "15m" },
      ["control-chars"] = { run = { "python", "tools/check-control-chars.py" }, timeout = "2m" },
      ["rule-ids"] = { run = { "python", "tools/check-rule-ids.py" }, timeout = "2m" },
      ["process-starts"] = { run = { "python", "tools/check-process-starts.py" }, timeout = "2m" },
      ["color-literals"] = {
        run = {
          "python",
          "tools/check-color-literals.py",
          "--root",
          "ui-kit/src",
          "--tokens",
          "ui-kit/src/tokens.css",
          "--tokens",
          "ui-kit/src/tokens-core.css",
        },
        timeout = "2m",
      },
      motion = {
        run = {
          "python",
          "ci-kit/check_motion.py",
          "--root",
          "ui-kit/src",
          "--tokens",
          "ui-kit/src/tokens.css",
        },
        timeout = "2m",
      },
      -- foreign actions on a commit; in CI the job ci-kit runs it (./ci-kit/check)
      ["action-pins"] = { run = { "python", "ci-kit/check_action_pins.py" }, timeout = "2m" },
      -- PSScriptAnalyzer as in the CI (one script, one version). It takes seconds, so quick runs it only when a .ps1 was
      -- changed. Without the module it skips itself; nothing is installed here.
      ["lint-ps1-changed"] = {
        run = { "tools/lint-ps1.ps1", "-Changed" },
        when = { os = { "windows" } },
        skip_exit = 3,
        timeout = "3m",
      },
      ["lint-ps1"] = {
        run = { "tools/lint-ps1.ps1" },
        when = { os = { "windows" } },
        skip_exit = 3,
        timeout = "3m",
      },

      -- the job rust of ci.yml (the Windows leg)
      clippy = {
        run = affected(RUST, {
          "cargo",
          "clippy",
          "--workspace",
          "--all-targets",
          "--all-features",
          "--locked",
          "--",
          "-D",
          "warnings",
        }),
        timeout = "40m",
      },
      ["rust-test"] = {
        run = affected(RUST, { "cargo", "test", "--workspace", "--all-features", "--locked" }),
        timeout = "40m",
      },
      ["mobile-clippy"] = {
        run = affected(MOBILE, {
          "cargo",
          "clippy",
          "--manifest-path",
          "mobile-plugin/Cargo.toml",
          "--all-targets",
          "--locked",
          "--",
          "-D",
          "warnings",
        }),
        timeout = "40m",
      },
      ["mobile-test"] = {
        run = affected(
          MOBILE,
          { "cargo", "test", "--manifest-path", "mobile-plugin/Cargo.toml", "--locked" }
        ),
        timeout = "40m",
      },

      -- the job supply-chain; audit and the pnpm audit read the network (an advisory database), so a red run of them
      -- is never kept for its tree
      deny = {
        run = affected(POLICY .. "," .. RUST, { "cargo", "deny", "check" }),
        timeout = "10m",
      },
      ["mobile-deny"] = {
        run = affected(
          MOBILE .. "," .. POLICY,
          { "cargo", "deny", "--manifest-path", "mobile-plugin/Cargo.toml", "check" }
        ),
        timeout = "10m",
      },
      -- 15m: a fresh snapshot has no cache of dates, and crates.io wants 1 s between two requests (240 crates: 344 s)
      ["lock-age"] = {
        run = affected(POLICY, { "python", "tools/check-lock-age.py", "--min-days", "7" }),
        timeout = "15m",
      },
      ["mobile-lock-age"] = {
        run = affected(
          POLICY,
          {
            "python",
            "tools/check-lock-age.py",
            "--min-days",
            "7",
            "--lock",
            "mobile-plugin/Cargo.lock",
          }
        ),
        timeout = "15m",
      },
      audit = { run = { "cargo", "audit" }, timeout = "10m", volatile = true },

      -- the jobs release-kit and ci-kit (the Windows leg)
      ["release-kit-test"] = {
        run = affected(
          "release-kit,tools/run-unittests.py",
          { "python", "tools/run-unittests.py", "--pattern", "test_*.py", "release-kit" }
        ),
        timeout = "30m",
      },
      ["ci-kit-test"] = {
        run = affected(
          "ci-kit,tools/run-unittests.py",
          { "python", "tools/run-unittests.py", "--pattern", "test_*.py", "ci-kit" }
        ),
        timeout = "10m",
      },

      -- the jobs ui-kit and web-kit (web-kit installs nothing of its own: it uses the install of ui-kit)
      ["ui-install"] = {
        run = affected(
          "ui-kit,web-kit",
          { pnpm, "--dir", "ui-kit", "install", "--frozen-lockfile", "--prefer-offline" }
        ),
        timeout = "10m",
      },
      ["ui-check"] = {
        run = affected("ui-kit", { pnpm, "--dir", "ui-kit", "check" }),
        timeout = "10m",
      },
      ["ui-test"] = {
        run = affected("ui-kit", { pnpm, "--dir", "ui-kit", "test" }),
        timeout = "15m",
      },
      ["ui-tools-test"] = {
        run = affected("ui-kit", { pnpm, "--dir", "ui-kit", "test:tools" }),
        timeout = "10m",
      },
      ["ui-lint-css"] = {
        run = affected("ui-kit", { pnpm, "--dir", "ui-kit", "lint:css" }),
        timeout = "10m",
      },
      -- no new legacy web pattern in ui-kit/src and web-kit/src (ui-kit/lint/legacy-scan.baseline.json)
      ["ui-lint-legacy"] = {
        run = affected("ui-kit,web-kit", { pnpm, "--dir", "ui-kit", "lint:legacy" }),
        timeout = "5m",
      },
      ["ui-audit"] = {
        run = { pnpm, "--dir", "ui-kit", "audit", "--audit-level", "high" },
        timeout = "5m",
        volatile = true,
      },
      ["web-test"] = {
        run = affected("web-kit", { pnpm, "--dir", "web-kit", "test" }),
        timeout = "10m",
      },
      ["web-check"] = {
        run = affected("web-kit,ui-kit", { pnpm, "--dir", "web-kit", "check" }),
        timeout = "10m",
      },
    },
  },
}
