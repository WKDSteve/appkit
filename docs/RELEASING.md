# Releasing

A version of `appkit` is a tag `vX.Y.Z` on `main`. There is no build to publish: the apps depend on
the tag, and `Cargo.lock` of each app pins its commit. The tag covers the Rust crates and the browser
kits (`ui-kit` as `appkit-ui`, `web-kit` as `appkit-web`) alike: an app pins all of them to the same
tag (`pnpm-lock.yaml` holds the commit of each kit), and its CI checks that the pins name one commit.

1. **`main` is green.** The CI of the very commit that gets the tag passed on Linux and Windows,
   with `cargo deny` and `cargo audit` (the workflow `ci`).

   **macOS gates nothing.** The Mac legs (`rust (macos-latest)`, `release-kit install.sh (macos-latest)`) are the
   workflow `ci-macos`, because GitHub's hosted Macs are at times not to be had and such a job ends its whole run as
   failed. So a green `ci`, and `testing ci remote` without a flag, say nothing about macOS. Before a tag that changes
   `release-kit/scripts/install.sh`, `release-kit/stamp.py` or code behind `cfg(unix)` / `cfg(target_os = "macos")`,
   read the Mac run: `testing ci remote --workflow=ci-macos`. Red with zero steps ("was not acquired by Runner") is an
   outage: rerun the failed jobs later (`gh run rerun <id> --failed`), or tag and say that macOS is unchecked. A red
   step is a finding and is fixed.
2. **The version says what changed.** While the version is `0.x`, a change of anything public
   (a type, a function, a field, a route of the core, the order or the meaning of a check of the
   guard) raises the minor number (`0.1.0` to `0.2.0`); a fix that keeps all of it raises the patch
   number. The crates keep `version = "0.0.0"` in their manifests: the tag is the version. Keep the change
   backward compatible where you can: an addition (`signOut`, the `lang` option of `assemble`) is a minor, and a name that
   goes away stays as a forward to the new one until `rg` finds no app that uses it (the apps sit beside this checkout
   under `E:\repos\<app>`); an app drops its own copy only after it took the tag.
   **A change of what `ui-kit` or `web-kit` does is tried in an app before the tag.** The tests here did not see
   v0.113.0 and v0.113.1 (step 4), nor did the unit tests of the apps: only the browser tests of an app did. So before
   the tag of a commit that changes the behaviour of a kit (not only its types or docs), the browser tests of at least
   one hub app run against that commit, and a red one that the pinned tag does not have stops the tag. testing-desktop
   is the small suite, tasks-desktop the wide one. In a throw-away worktree of the app, nothing of it committed:

   ```sh
   # <sha>: the full commit, pushed to appkit; <old>: the tag the app pins
   sed -i 's|appkit", tag = "<old>"|appkit", rev = "<sha>"|' Cargo.toml
   sed -i 's|appkit#<old>&path|appkit#<sha>\&path|' ui/package.json
   pnpm --dir ui install --no-frozen-lockfile
   grep -c <sha> Cargo.toml ui/package.json ui/pnpm-lock.yaml   # none may be 0: then the old kit would be tested
   pnpm --dir ui build && cargo build && pnpm --dir ui e2e
   ```

   The engine is the one of the app's `engine.lock`, as in its CI: checkouts of those commits, named by
   `TESTING_ENGINE_DIR`, `LIB_NVIM_DIR` and `TASKS_NVIM_DIR` (testing-desktop) or `TASKS_ENGINE_DIR` and
   `LIB_NVIM_DIR` (tasks-desktop). Without them the tests take what lies under `REPOS_DIR`.
3. **Tag and push.** `git tag -a vX.Y.Z -m "..."` on the green commit, `git push origin vX.Y.Z`.
4. **A tag is never moved or deleted.** A mistake is fixed in the next version. Each app checks in its
   CI that the commit its `Cargo.lock` pins is the one its tag names now, so a moved tag is noticed.
   A tag that turned out wrong stays, and is listed here; an app never takes it:
   - `v0.113.0` and `v0.113.1`: the hint popup of `ui-kit` (`tooltip.ts`) held back too much. v0.113.0 left out the
     popup of every focus the page gave after a click (the info buttons and floats of the apps lost their hint),
     v0.113.1 also that of a focus from the body into an open dialog (a button disabled while it works drops the focus
     there). Take `v0.113.2` or later.
5. **Every app takes a fix of the guard.** A change to the guard, the pairing, the sessions or the
   limits that closes a hole is taken by every app that uses the kit, not only by the one that found
   it: the change names the apps and their tasks.
6. **Move the apps with one command.** An app pins the tag in several places that must agree (the
   `uses:` lines of its workflows, `tools/release-kit.pin`, and for the hub apps `Cargo.toml`,
   `ui/package.json` and both lock files; for docmap-desktop `src-tauri/Cargo.toml` (appkit-core),
   `web/package.json` (appkit-web) and their lock files; for pult, which has no page, `Cargo.toml` and
   `Cargo.lock`; takt and streamtap pin in their workflows and crates of appkit in `Cargo.toml`: takt's
   `apps/takt-player` (`appkit-uninstall`, `appkit-check-start`, both for its Rust 1.90, never `appkit-core`) with
   the root `Cargo.lock`, streamtap's `desktop/crates/streamtap-app` and `-sink` with `desktop/Cargo.lock`; after
   their refresh every crate of appkit in that lock must carry the tag); for ai-desktop `ui/package.json` and
   `e2e/package.json` (appkit-ui) with their lock files and the page built from them, `dashboard/`, which is checked in).
   `python tools/bump-apps.py vX.Y.Z` edits all of them in `ai-desktop`, `docmap-desktop`, `tasks-desktop`,
   `rules-desktop`, `testing-desktop`, `hub-desktop`, `pult`, `takt` and `streamtap` (`--apps a,b` for some,
   `--dry-run` to look first, `--commit` to also commit each app; it never pushes), refreshes the lock
   files, and runs each app's own pin check and, in an app that has one, its lock-age check (`--min-days`,
   default 7): a crate the refresh pulled in younger than that is named and the app is not done; `--hold-back`
   puts it back to the version of appkit's own `Cargo.lock` and checks again. A bump moves the kit only: each
   `Cargo.lock` is compared before and after the refresh, and an edge of another crate that `cargo update -p` moved
   (windows-sys under tempfile, rustix, errno, whose ranges span several 0.x lines) is named and the app is not done;
   `--allow-lock-drift` takes it and names it in the body of the bump commit. Before it gives up, the script puts
   each such edge back to the state before the refresh and checks the lock with `cargo metadata --locked`: when Cargo
   takes it, the edge is named ("put back outside appkit") and the bump goes on; when Cargo refuses (an edge is
   needed by the new tag), the lock stays as refreshed and the app is not done. After the checks a page app
   (`ui/`, `web/`; ai-desktop too) runs its unit tests (`pnpm test`, after `pnpm install --frozen-lockfile` in a folder without
   `node_modules`): red tests name the app as not done, `--no-tests` skips them. It refuses a tag that is not on
   origin or that step 4 lists as wrong (it reads the list there), and skips an app whose files
   to edit hold uncommitted work. It never lowers a pin: an app whose
   clone or upstream (after a fetch) already pins a newer tag is skipped, also in `--dry-run` ("would lower");
   `--allow-downgrade` lowers it on purpose. Then push each app (read `git log origin/main..HEAD` first) and
   watch its CI.

   A tag that asks an app for more than its pins (a change of its own code, such as `v0.56.0`: the hub is a
   window program) gets an entry in `BY_HAND` of the script. The bump prints it for each app whose pin is
   older ("by hand, not part of the bump commit"); the app makes that change in a commit of its own.

   `release-kit/publish` takes `notices:` (the notices file of an embedded kit, `THIRD_PARTY_NOTICES.md` of
   `appkit-ui` for a hub app): the app's workflow copies the file into the stage folder before it packs, and the
   publish stops when an archive lacks it (`release-kit/README.md`). That is a change of the app's workflow, not
   of its pins, so the apps take it by hand after the bump.

   A session that works in a worktree of the app (`<repo>/.claude/worktrees/<chat>`, whose name is not the app's)
   bumps it in place: `python tools/bump-apps.py vX.Y.Z --apps <app> --app-dir <that worktree>` (exactly one app; no
   junction named after the app in a scratch folder).

   Other sessions at work in the apps are no reason to wait: `--worktree` (implies `--commit`) makes each
   bump in a throw-away git worktree of the app's `HEAD`, so their uncommitted work neither skips the app nor
   slips into the lock files (`cargo update` resolves the whole workspace, and pnpm runs `--lockfile-only`
   there), and moves the commit into the clone's branch as a fast-forward. When their changes touch the same
   files, or the branch moved meanwhile, the commit waits on `bump/appkit-<tag>` and the app counts as not done.
   A branch with an upstream is compared with it after a `fetch` first. If it is only behind and the clone
   is clean, it is fast-forwarded before the bump. If it is behind with uncommitted changes, or has diverged,
   the bump is built on the upstream's tip, not on the old local state, and waits on `bump/appkit-<tag>`.
   The script names the way onto `main`: `git push origin bump/appkit-<tag>:main` once checked, then
   `git pull --rebase` in the clone once its own work is committed.

   While working on appkit and an app at the same time, do not bump at all: use a `[patch]` in an
   uncommitted `.cargo/config.toml` of the app (README of appkit). Tag and bump when the change is done.
