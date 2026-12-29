# ci-kit

The part of the CI that every native app needs the same way, pinned like `release-kit`: an app takes a version of
appkit and with it the plan job, the Neovim install, the lock-age cache and the guard of its workflow. The jobs themselves
(Rust, UI, browser tests, installers) stay in the app: they are too different to share. The kit is no generator: nothing
is copied into the app except a one-line `uses:` and the file of paths.

| Part | What it does |
|---|---|
| `plan/` | A GitHub Action, the body of the job `plan`: asks testing.nvim (`testing ci reuse`) per job whether an earlier run of this workflow had it green for an ancestor with its paths unchanged, and answers `results` and `parts`. Its work is `ci_plan.py`. |
| `nvim/` | A GitHub Action: the Neovim of `tools/nvim.lock`, checked by its SHA256 before anything of it is used (`nvim_lock.py`, Windows). |
| `lock-age/` | A GitHub Action: runs the app's `tools/check-lock-age.py` with the publication dates kept in the cache of GitHub, saved only after a check that went through. A second lock file is a second call with `lock:` (the key of its cache) and `args: --lock <file>`. |
| `motion/` | A GitHub Action: the CSS of a page takes the times and curves of its motion from tokens and moves nothing that costs a layout (`check_motion.py`, below). |
| `check/` | A GitHub Action: the guard of the shape of the workflow (`check_ci.py`), run from the pinned kit, so no copy in the app can drift. It also runs the check of the copies and of the action pins below. |
| `copies/` | A GitHub Action: the app's copies of appkit's tools are the files of the pinned appkit (`check_copies.py`). Only for a repository without `check/`, which runs it anyway. |
| `checkout/` | A GitHub Action for a job on a self-hosted runner: the one commit with a handful of git calls (`checkout.sh`), no history, no tags, no submodules, no token on the disk; in every doubt `actions/checkout` runs instead (output `lean`: `true` or `false`), and a path that leads out of the workspace ends it red. Inputs `repository`, `ref`, `path`, `token` as there, and `keep` (folders that stay, from the top: `target/`). A job that needs history or tags, or that pushes, keeps `actions/checkout`. |
| `pnpm-resolution/` | A GitHub Action: the `resolution:` of every appkit package of the page's `pnpm-lock.yaml` still carries `path: <folder>` (`check_pnpm_resolution.py`). One check for all apps, see below. |

## The shape every app's CI has

1. **`plan` first, seconds.** It needs nothing and nothing runs without it. One run of a newer push ends the older one
   (`concurrency`, `cancel-in-progress`); the jobs the older run had green count for the newer run, so nothing is lost.
2. **The cheap checks (`hygiene`) are red within two minutes**, before the builds and the browser tests.
3. **The preparation once**: what several jobs need (the hub binary, the page) is built in one job and handed on as an
   artifact; split tests (`browser x4`) run side by side on it.
4. **The paths of every job are named once**, in `.github/ci-plan.txt`, never as `paths:` filters per job: a filter that
   skips a job leaves it unreported and breaks `needs`, and `plan` shows `reuse` where a job did not run.
5. **A step that follows another does not wait for it** unless it needs its result: `if: ${{ !cancelled() && ... }}`,
   never `always()` (it runs after a cancel, too).

The reference is `tasks-desktop` (`.github/workflows/ci.yml`): the four jobs one after the other took 38.8 minutes on one
self-hosted runner, side by side on hosted runners 11 to 14.

## Using it

`.github/ci-plan.txt` (format in `ci_plan.py`):

```
visibility: public
@common = tools,.github,Cargo.toml,Cargo.lock
@hub = @common,crates,ui
ui = @common,ui
rust = @hub
browser x4 = @hub
hygiene =
```

`.github/workflows/ci.yml`:

```yaml
jobs:
  plan:
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    permissions: { actions: read, contents: read }
    outputs:
      results: ${{ steps.plan.outputs.results }}
      parts: ${{ steps.plan.outputs.parts }}
    steps:
      - uses: actions/checkout@<sha> # vX
        with: { persist-credentials: false }
      - id: plan
        uses: WKDSteve/appkit/ci-kit/plan@<sha> # vX.Y.Z
        with:
          full: ${{ inputs.full }}          # a run by hand with `full` takes nothing over
          token: ${{ github.token }}
  hygiene:
    needs: plan
    if: ${{ fromJSON(needs.plan.outputs.results).hygiene != 'reuse' }}
    steps:
      - uses: actions/checkout@<sha> # vX
      - uses: WKDSteve/appkit/ci-kit/check@<sha> # vX.Y.Z
      - uses: WKDSteve/appkit/ci-kit/lock-age@<sha> # vX.Y.Z
  browser:
    needs: [plan, hub]
    if: ${{ fromJSON(needs.plan.outputs.results).browser != 'reuse' }}
    strategy:
      fail-fast: false
      matrix:
        part: ${{ fromJSON(needs.plan.outputs.parts).browser }}   # the member is the list; no second fromJSON
    # E2E_SHARD: ${{ matrix.part }}/4
```

`plan` never fails the run for a failed query (it runs `testing ci reuse` with `continue-on-error`): the worst case is a
full run. Only a wrong plan file fails it.

## Pin, release, and how an app takes a new version

- Every `uses: WKDSteve/appkit/ci-kit/<part>@<40 hex>` of an app names **one** commit, with the tag in the comment
  (`# v0.88.0`), as for `release-kit`. The guard (`check/`) refuses two commits and every other action that is not on a
  commit. The app's pin check (`tools/check-appkit-pin.py`) reads these lines as it does those of the release kit and checks
  that the tag still points at the commit.
- A version of the kit is a tag of appkit (`docs/RELEASING.md`). `tools/bump-apps.py` moves the pins of an app in one commit.
  The kit's first version is **v0.88.0**.
- The guard runs from the pinned kit; a change of the rules of the shape reaches an app by its next bump, in one place.

## What the guard (`check_ci.py`) holds

Every `uses:` on a commit and all kit actions on the same one; a job `plan` that uses `ci-kit/plan`; every other job with
`needs: plan` and an `if:` that reads `needs.plan.outputs`; every job of the plan file present; `permissions`,
`concurrency` and `timeout-minutes`; no `fromJSON(fromJSON(…))` (a matrix that fails to evaluate drops its job without a
message); no `always()`; no `tar -t… | grep -q` (GNU tar dies of SIGPIPE under `pipefail`);
no `pull_request` trigger in a workflow with a self-hosted job (a pull request would run its code on the maintainer's
machine); with `visibility: private` no GitHub-hosted runner. A warning (exit code stays 0) when a self-hosted job uses
more than three actions: each JavaScript action opens a window through the runner's Node until the runner service plan
has solved that.

The kit says which runner a job may take; it does not change any. A public repository may use hosted runners (free),
a private one has none here.

## Foreign actions on a commit (`check_action_pins.py`)

A tag or a branch of an action can be moved by its owner. Part of `check/`, so an app gets it with its next pin. Red is a
`uses:` of an action outside `WKDSteve/*` and `./` (`actions/*` counts: the apps pin it already) that is not `owner/repo[/path]@<40 hex>` (an image:
`docker://image@sha256:<64 hex>`): a tag, a branch, a short SHA, no ref. A reusable workflow counts too.

- Read are the tracked files GitHub can run: `*.yml` / `*.yaml` below `.github/workflows/` and every `action.yml` /
  `action.yaml`. Test data is not: a workflow anywhere else is none, and an action file below `testdata/` or `fixtures/`
  is read only when a `./` reference names it.
- A scan of the lines, not a YAML parser (the rule `ACT-01` of testing.nvim): comments and block scalars (`run: |`) are
  text. A quoted or plain text over several lines is read line by line.
- The workflow `check_ci.py` holds is stricter (every action on a commit). What it refuses there is not said twice.

Locally (from the app): `python <appkit>/ci-kit/check_action_pins.py`; exit 0 holds, 1 lists file and line, 2 means
nothing could be checked.

## The pnpm resolution check (`pnpm-resolution/`)

A `pnpm add` or `pnpm update` can rewrite the `resolution:` of `appkit-ui` / `appkit-web` in `pnpm-lock.yaml` without
`path: ui-kit` / `path: web-kit`. The machine that ran it keeps working; a fresh `pnpm install --frozen-lockfile` extracts the
whole repository and finds no package files. This was a copy in `tools/check-appkit-pin.py` of every app; it lives here once.

- The packages are **read from the lock**: everything it takes from `WKDSteve/appkit` (a dependency with a
  `github:WKDSteve/appkit#<tag>&path:<folder>` specifier, or an entry of `packages:` named by that repository). An app that
  takes `appkit-ui` alone (rules-desktop) is checked for that alone; nothing is listed per app. `require` names packages
  that must be there (an app that always has both says `appkit-ui,appkit-web`).
- Every entry of a package needs `path: <its folder>` in its `resolution`. The pnpm 10.29.2 form `{path, tarball}` is valid,
  as is `{gitHosted: true, path, tarball}`; `integrity` and `gitHosted` are not demanded (an `integrity` written earlier
  fails to extract the new tarball). A resolution without `path:` is reported, as is a dependency without a package entry or a key
  that lost its `#path:`.
- Not part of it: the pin of `Cargo.lock` to the tag and the actions of the release-kit (the app's `check-appkit-pin.py`).

In the app's hygiene job, after the checkout, pinned like every part of the kit:

```yaml
      - uses: WKDSteve/appkit/ci-kit/pnpm-resolution@<sha> # vX.Y.Z
        with:
          lock: ui/pnpm-lock.yaml        # the default
          require: appkit-ui             # optional
```

Locally (from the app): `python <appkit>/ci-kit/check_pnpm_resolution.py --lock ui/pnpm-lock.yaml`; exit 0 holds, 1 lists
the findings, 2 means the lock cannot be read. The job `ci-kit` of this repository shows it on a test app: the lock
fixtures of the four apps (`testdata/pnpm-locks/`) go through the action.

## The motion check (`motion/`)

Reads the tracked `.css` and `.svelte` files under `roots` (default `ui/src`) and refuses:

| Rule | What it finds |
|---|---|
| `time` | A time or a curve written out in a `transition` or an `animation` (`200ms`, `ease-out`, `cubic-bezier(...)`), also as the fallback of a `var()`, in a custom property outside the files of `tokens`, and in a transition of Svelte (`transition:fade={{ duration: 200 }}`). A zero passes. |
| `all` | `transition: all`, also where no property is named. |
| `layout` | A `transition` or `@keyframes` over `width`, `height`, `top`, `right`, `bottom`, `left`, `margin`, `padding`, their logical forms, `inset` or the tracks of a grid. |

```yaml
      - uses: WKDSteve/appkit/ci-kit/motion@<sha> # vX.Y.Z
        with:
          tokens: ui/src/palette.css
```

Put it in the hygiene job. A place that stays goes into the app's `tools/motion.allow`, one line per file:
`<path> <number of findings> <reason>`; a number that no longer fits is a failure too. On your machine, in the app's
folder: `python <appkit>/ci-kit/check_motion.py --root ui/src`. Scripts and `.ts` files are not looked at.

## The copies of appkit's tools (`check_copies.py`)

`tools/check-control-chars.py` and its test are copied into every app (in `tools/` or `scripts/`), so that they run there
without appkit. The check compares them with the files of the appkit the app pins; one changed byte is red (line ends do not
count), and so is the tool without its test. An app without the tool is not asked for it.

- A change of the tool goes into appkit first. An app takes it with the bump of its pin: `python
  <appkit>/ci-kit/check_copies.py` in the app, with that commit checked out, names what to copy.
- What an app needs of its own stays out of the copy: a file with such characters on purpose is named in the call
  (`check-control-chars.py --allow <file>`), a test of its own is a file of its own.

## Tests

```
python -m unittest discover -s ci-kit -p "test_*.py" -v
```

The tests run the guard against a workflow and take one rule away at a time (`test_ci_kit.py`), and the lean checkout
against repositories in a temp folder (`test_checkout.py`). The reference
workflow is the one of tasks-desktop, which takes `plan/` and `check/` from the kit.

## Development builds of the Android app (`android-*`)

Four actions, one job each, so that the key is only ever next to a finished package. The workflow of an app (name it
`android-dev.yml`) runs after its green CI on `main`:

| Job | Action | Permissions | What it has |
|---|---|---|---|
| decide | `android-decide` | `contents: read`, `actions: read` | the history; skips when nothing that lands in the app changed |
| build | `android-build` | `contents: read` | the sources and their dependencies, no secret |
| sign | `android-sign` | none | environment `android-dev` (branch `main` only), the unsigned package, no checkout |
| publish | `android-publish` | `contents: write` | the signed files, no secret, no checkout |

The key is made once with `new-android-dev-key.ps1`, in the maintainer's own terminal. The certificate is pinned in
the variable `ANDROID_DEV_CERT_SHA256` of the environment, so a commit cannot change what is accepted. Environments of
a private repository need a paid GitHub plan.

What this does not protect against: the build job runs the app's code and its dependencies, and what they put into
the package gets signed. The job with the key only makes sure that it is this app, this version code, not a debug
build, and signed with this key.
