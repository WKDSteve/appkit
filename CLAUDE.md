# appkit

The shared base of the desktop apps (tasks-desktop, rules-desktop, testing-desktop, hub-desktop, pult, ai-desktop,
docmap-desktop). Read [README.md](README.md) first: what each crate and `ui-kit` / `web-kit` is, and what goes where.
The kit knows no app; code moves here when a second app needs it, not ahead of time.

## Before you change something

- Security: [SECURITY.md](SECURITY.md). The guard of `appkit-hub` (`crates/appkit-hub/src/guard.rs`) has nine steps
  in a fixed order, and the page gets a strict CSP with Trusted Types. Do not loosen either to make a feature work.
- Processes start only through `appkit_core::child` and `appkit_hub::launch` ([docs/PROCESSES.md](docs/PROCESSES.md)).
- Colours in the CSS of `ui-kit` come from `ui-kit/src/tokens.css` only (`tokens-core.css` repeats a part of it, held
  by `tokens.test.ts`).
- Releases and how the apps take a tag: [docs/RELEASING.md](docs/RELEASING.md), `tools/bump-apps.py`. An app picks up
  the kit only by its pins (crates, `appkit-ui`, `appkit-web`, release-kit); this file and `.mwgrc` do not reach
  the apps, each app has its own.

## Checks

CI (`.github/workflows/ci.yml`, the macOS legs in `ci-macos.yml`) runs on pushes to `main`. Run what you touched before you push:

- Rust: `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --all-features --locked -- -D warnings`,
  `cargo test --workspace --all-features --locked`
- Tools and hygiene: `python tools/run-unittests.py tools` (the same tests as `python -m unittest discover tools`, four
  processes side by side; the release kit: `python tools/run-unittests.py --pattern "test_*.py" release-kit`), `python tools/check-control-chars.py`, `python ci-kit/check_action_pins.py`,
  `python tools/check-process-starts.py`, `python tools/check-color-literals.py --root ui-kit/src --tokens ui-kit/src/tokens.css --tokens ui-kit/src/tokens-core.css`, `python ci-kit/check_motion.py --root ui-kit/src --tokens ui-kit/src/tokens.css`
- `ui-kit`: `pnpm install --frozen-lockfile && pnpm check && pnpm test && pnpm test:tools && pnpm test:browser && pnpm lint:css && pnpm lint:legacy`
- `web-kit`: `pnpm test && pnpm check` (needs the install of `ui-kit`)

Before a push the whole stand is checked in a worktree of its own with `testing ci commit` (`.testing.lua`, the steps of
`.github/workflows/ci.yml`; profiles `fast`, `quick`, `full`): `nvim -n -i NONE --headless -u NONE -l "$REPOS_DIR/testing.nvim/scripts/testing.lua" ci commit HEAD --base=origin/main --no-wsl --root=<appkit> -- --cached`
(`--quick --no-wsl` per commit; cargo and node live on Windows, so never `--wsl`; set `CARGO_TARGET_DIR` to the `target/`
of the main checkout). Expensive steps run through `tools/ci-affected.py` and only when the diff reaches their folders.
Not in it: the MSRV check (toolchain 1.90.0), the hosted Ubuntu jobs and ci-kit (`testing ci remote`) and the hosted macOS jobs (`testing ci remote --workflow=ci-macos`).

Commits: `type(scope): what changed` (scopes such as `hub`, `ui-kit`, `web-kit`, `release-kit`), a body that says why.

## Web platform

- Browser Support: Baseline `widely` available (`.mwgrc`, `browserslist` in `ui-kit` and `web-kit`). Every app on the
  kit holds `widely` or newer (pult: `newly`) since 2026-11-21, no app keeps an older floor any more. A feature that is
  not `widely` yet (`closedby`, anchor positioning, the File System Access API) only with feature detection and a
  fallback; a check that only a test environment needs (jsdom lacks `elementsFromPoint`, `showPopover`) is not a fallback
  for a browser and stays.
- Before you write browser code, ask the modern-web guidance for the feature (run it with `DISABLE_TELEMETRY=1`):
  `npx -y modern-web-guidance@latest search "<topic>"`, then `retrieve <id>`. Prefer the platform feature (dialog,
  popover, anchor positioning, `:has()`, container queries) over a script that imitates it, with a fallback when the
  feature is below the target.
- Feature detection, not browser sniffing. Polyfills where browsers still in use need them (rather one too many), run only after the check. Nothing that the CSP (`script-src 'self'`, Trusted Types) would refuse:
  no `innerHTML` with strings, no inline `<script>` or `<style>`, no `eval`.
- `pnpm -C ui-kit lint:legacy` is a gate in the CI jobs `ui-kit` and `web-kit`: the legacy scan of the pinned scanner (an
  exact devDependency of `ui-kit`, the pnpm supply-chain policy applies) finds nothing in `ui-kit/src` and `web-kit/src`
  beyond `ui-kit/lint/legacy-scan.baseline.json`. A new finding is fixed, or goes there with its reason; a new version of
  the scanner is raised on purpose and renews the file in the same commit.
- Every CSS feature of `ui-kit` (its files and each component's `<style>`) is checked against the same target by
  Biome's `useBaseline` (`ui-kit/biome.jsonc`, `pnpm lint:css`, an exact devDependency; 0 findings on 2026-12-16). CI
  runs it as a gate. A finding is fixed with `@supports` and a fallback; an exception in `biome.jsonc` only where the
  fallback stands next to it (a prefix, a font list), held by `ui-kit/lint/baseline.test.mjs`.
- `.claude/settings.json` sets `DISABLE_TELEMETRY=1` and allows only `npx -y modern-web-guidance@latest *`.
- A field is at least 16 px (iOS Safari zooms in below that): a component that sets its own `font: inherit` on an
  `input` sizes it again with `max(1rem, var(--font-size))` (`base.test.ts` reads Palette and DocsDialog). A target
  (the info button, a handle) is at least 24 px, and 44 px under `(pointer: coarse)`.
- Widgets are held by `widgets.axe.dom.test.ts` (axe in light and dark; jsdom has no layout, so the contrast of the
  colours is computed from `tokens.css` in `tokens.test.ts`) and by the APG tests of each widget. Sign-out is one
  function for every app: `signOut(logout, forget)` from `appkit-ui/signout`; the app only says what it forgets.
- Rules: the maintainer's ruleset for the web platform (private, so not named or cited here by id; `tools/check-rule-ids.py`
  fails the CI on an id in any tracked file: say what the rule says).
- Git: in a cloud session (`CLAUDE_CODE_REMOTE` is set) never push to `main`, only to your own `claude/…` branch; a local session lands it by rebase and the device key re-signs it. "Push to main" applies locally only.
