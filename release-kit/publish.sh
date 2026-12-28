#!/usr/bin/env bash
# release-kit/publish.sh: put the built files of an app, its stamped install scripts and the checksums
# of all of them on a GitHub release. Called by release-kit/publish/action.yml; everything comes in
# through the environment (see there), and the GitHub CLI `gh` does the talking.
#
#   TAG=latest   the rolling build (nightly and stable are the same, with the pre-release of their own name):
#                the pre-release `latest` is made if missing; SHA256SUMS goes
#                first (no stale checksums for files that change), then the files, then files of an
#                earlier build that this one no longer has, then the checksums, and LAST the tag
#                moves to SHA and the page names it. A run that stops in between leaves the page
#                naming the previous commit.
#   Both carry `version.json` (made here, see version_json.py) next to the install scripts, and it is
#   listed in SHA256SUMS like every other file.
#   TAG=vX.Y.Z   a release: a draft is made if there is none (a published release is never touched
#                again), the files and the checksums are attached, and it stays a draft for a person
#                to open.
#
#   KEEP         names of files (one per line, rolling builds only) that this build does not have and that stay
#                from the build that is up: an app names its macOS file here when GitHub had no Mac for the job,
#                and only then (a job that ran and failed stops the publish in the app's workflow). The file is
#                read back from the release, listed in SHA256SUMS again, and version.json and the page name the
#                commit it was built from. A release has no earlier build to keep anything of.
#
#   STEP=all     (the default) both halves in one call.
#   STEP=stage   only the first half: the files, the stamped scripts and version.json go into the folder STAGE and
#                their checksums into STAGE.sums; nothing is sent. Between the two halves the action attests exactly
#                these bytes (actions/attest), which is why the second half must not stage again: version.json
#                carries the time of the build.
#   STEP=upload  only the second half: what STAGE holds goes up, after checking it still matches STAGE.sums.

set -euo pipefail

say() { printf '%s\n' "$*"; }
fail() {
    printf '::error::release-kit publish: %s\n' "$*" >&2
    exit 1
}

: "${GITHUB_REPOSITORY:?}"
: "${TAG:?}" "${FILES:?}" "${EXPECT:?}" "${KIT:?}"
SHA="${SHA:-}"
APP="${APP:-}"
EXTRA="${EXTRA:-}"
NOTICES="${NOTICES:-}"
NOTES_FILE="${NOTES_FILE:-}"
TITLE="${TITLE:-}"
VERSION="${VERSION:-}"
PYTHON="${PYTHON:-python3}"
STEP="${STEP:-all}"
STAGE="${STAGE:-}"
KEEP="${KEEP:-}"
case "$STEP" in
    all | stage | upload) ;;
    *) fail "step must be all, stage or upload, got '$STEP'" ;;
esac
[ "$STEP" = all ] || [ -n "$STAGE" ] || fail "step $STEP needs STAGE, the folder of the staged files"
# The action attests between the halves (ATTEST=true); actions/attest needs the job's OIDC token, which GitHub hands
# out only with `id-token: write`. Said here, before anything is staged, rather than by the attestation's own error.
if [ "$STEP" = stage ] && [ "${ATTEST:-}" = true ] && [ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ]; then
    fail "attest is on, but this job has no OIDC token: give the publish job 'id-token: write' and 'attestations: write', or set attest: false"
fi
# No page tells a person to run a download: a person downloads the setup in the browser, checks SHA256SUMS and starts
# it (README, "How a person installs on Windows"). Checked before anything is staged or sent, in the words of the page
# and in the README of the app (README.md and its translations, README.<lang>.md, in the folder the action runs in),
# the two places the install line was written down. A download piped into iex inside a new powershell.exe that
# switches the execution policy off stops the publish: Microsoft Defender reports that command line as
# Trojan:Win32/Commando.B!ml and nothing is installed. A download piped into iex alone, or made a script block, is
# warned about: an app whose pages still have it can take a newer kit first and change its pages after. The same
# patterns as InstallLineTest of test_release_kit.py.
WRAPPED_INSTALL_LINE='-(executionpolicy|ep|ex)[[:space:]]+bypass.*\|[[:space:]]*(iex|invoke-expression)([^[:alnum:]_-]|$)'
PIPED_INSTALL_LINE='(^|[^[:alnum:]_-])(irm|iwr|invoke-restmethod|invoke-webrequest)[[:space:]].*\|[[:space:]]*(iex|invoke-expression)([^[:alnum:]_-]|$)|\[scriptblock\]::create\([[:space:]]*\([[:space:]]*(irm|iwr|invoke-restmethod|invoke-webrequest)([^[:alnum:]_-]|$)'
for doc in ${NOTES_FILE:+"$NOTES_FILE"} README.md README.*.md; do
    [ -f "$doc" ] || continue
    if hit="$(grep -Ein -m 1 -e "$WRAPPED_INSTALL_LINE" "$doc")"; then
        fail "$doc:${hit%%:*} wraps the install line in a new powershell with the execution policy switched off, which Microsoft Defender reports as a trojan; name the way through the browser: download the setup and SHA256SUMS, check it, start it: ${hit#*:}"
    fi
    if hit="$(grep -Ein -m 1 -e "$PIPED_INSTALL_LINE" "$doc")"; then
        printf '::warning::release-kit publish: %s:%s pipes a download into iex; name the way through the browser instead (download the setup and SHA256SUMS, check it, start it; release-kit README, "How a person installs on Windows"): %s\n' "$doc" "${hit%%:*}" "${hit#*:}" >&2
    fi
done

# On a Windows runner `runner.temp` is a path with backslashes; Git Bash wants its own form.
if [ -n "$STAGE" ] && command -v cygpath > /dev/null 2>&1; then STAGE="$(cygpath -u "$STAGE")"; fi

# gh_retry and release_there, shared with prepare.sh.
# shellcheck source=release-kit/gh.sh
. "$KIT/gh.sh"

# The rolling channels: the pre-release of that name, whose files are replaced by each build.
case "$TAG" in
    latest | nightly | stable)
        [[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || fail "the rolling build needs sha, a full commit id (got '$SHA')"
        case "$TAG" in
            latest) LABEL="Rolling build" ;;
            nightly) LABEL="Nightly build" ;;
            stable) LABEL="Stable build" ;;
        esac
        ;;
    v[0-9]*.[0-9]*.[0-9]*)
        [[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+[A-Za-z0-9.-]*$ ]] || fail "the tag $TAG is not vX.Y.Z"
        ;;
    *) fail "tag must be latest, nightly, stable or vX.Y.Z, got '$TAG'" ;;
esac
[ -z "$KEEP" ] || [ -n "${LABEL:-}" ] || fail "keep is for a rolling build: a release holds what was built for it"
# The title of a release page (a rolling build names its commit itself).
TITLE="${TITLE:-$TAG}"
[[ "$TITLE" != *$'\n'* ]] || fail "title must be one line"
[[ "$EXPECT" =~ ^[0-9]+$ ]] || fail "expect must be a number, got '$EXPECT'"
[[ "$APP" =~ ^[A-Za-z0-9._-]+$ ]] || fail "app must be a plain word, got '$APP'"

stage_files() {
[ -d "$FILES" ] || fail "no folder $FILES (download the build artifacts there first)"
# The built files: exactly as many as expected, plain names, nothing in sub folders.
mapfile -t built < <(find "$FILES" -mindepth 1 -maxdepth 1 -type f -printf '%f\n' | LC_ALL=C sort)
if [ "${#built[@]}" -ne "$EXPECT" ]; then
    fail "${#built[@]} file(s) in $FILES instead of $EXPECT: a system is missing (${built[*]:-none})"
fi
if [ -n "$(find "$FILES" -mindepth 1 -maxdepth 1 ! -type f -print -quit)" ]; then
    fail "$FILES holds a folder: download the artifacts with merge-multiple: true"
fi

if [ -n "$STAGE" ]; then
    mkdir -p "$STAGE"
    [ -z "$(ls -A "$STAGE")" ] || fail "the stage $STAGE is not empty"
    stage="$STAGE"
else
    stage="$(mktemp -d)"
    trap 'rm -rf "$stage"' EXIT
fi

add() {
    local from="$1" name
    name="$(basename "$from")"
    [[ "$name" =~ ^[A-Za-z0-9._-]+$ ]] || fail "the file name $name is not a plain word"
    [ "$name" != "SHA256SUMS" ] || fail "SHA256SUMS is made here, not given"
    [ ! -e "$stage/$name" ] || fail "two files are called $name"
    cp "$from" "$stage/$name"
}

for name in "${built[@]}"; do
    add "$FILES/$name"
done
while IFS= read -r extra; do
    [ -n "$extra" ] || continue
    [ -f "$extra" ] || fail "no such extra file: $extra"
    add "$extra"
done <<< "$EXTRA"

# Notices of the code the program embeds (THIRD_PARTY_NOTICES.md of appkit-ui): MIT wants the notice in every copy, so
# every archive among the built files must hold the file (the app puts it into the stage folder before it packs), and
# the file itself goes up beside the files, which also covers a bare program (the rolling build of Windows).
if [ -n "$NOTICES" ]; then
    [ -f "$NOTICES" ] || fail "no such notices file: $NOTICES"
    notice_name="$(basename "$NOTICES")"
    for name in "${built[@]}"; do
        case "$name" in
            *.tar.gz | *.tgz | *.zip) ;;
            *) continue ;;
        esac
        "$PYTHON" "$KIT/archive_has.py" "$FILES/$name" "$notice_name" ||
            fail "the archive $name does not hold $notice_name: copy $NOTICES into the stage folder before packing"
    done
    add "$NOTICES"
fi

# The install scripts of the kit, stamped for this app and this channel.
# The action sets ATTEST=true when it attests the staged files: the scripts then insist on an attestation.
attested=""
[ "${ATTEST:-}" != true ] || attested=1
stamp() {
    local source="$1" out="$2" kind="$3" program="$4" release_asset="$5" rolling_asset="$6"
    shift 6
    # More options for the stamper (the macOS build of install.sh).
    local more=("$@")
    [ ! -e "$stage/$out" ] || fail "two files are called $out (an extra file and the stamped script)"
    "$PYTHON" "$KIT/stamp.py" "$KIT/scripts/$source" "$stage/$out" \
        --repo "$GITHUB_REPOSITORY" --channel "$TAG" --app "$APP" --kind "$kind" --program "$program" \
        --release-asset "$release_asset" --rolling-asset "$rolling_asset" --attested "$attested" ${more[@]+"${more[@]}"} ||
        fail "cannot stamp $source"
}
if [ -n "${WINDOWS_KIND:-}" ]; then
    stamp install.ps1 install.ps1 "$WINDOWS_KIND" "${WINDOWS_PROGRAM:-}" \
        "${WINDOWS_RELEASE_ASSET:-}" "${WINDOWS_ROLLING_ASSET:-}" \
        --release-companion "${WINDOWS_RELEASE_COMPANION:-}" --rolling-companion "${WINDOWS_ROLLING_COMPANION:-}"
    # The script installs without a companion that SHA256SUMS does not list (an older release), so one that is named here
    # and was not built would be missing without a word.
    case "$TAG" in
        latest | nightly | stable) companion="${WINDOWS_ROLLING_COMPANION:-}" ;;
        *) companion="${WINDOWS_RELEASE_COMPANION:-}" ;;
    esac
    companion="${companion//'{version}'/${TAG#v}}"
    companion="${companion//'{triple}'/x86_64-pc-windows-msvc}"
    if [ -n "$companion" ] && [ ! -f "$stage/$companion" ]; then
        fail "the companion $companion is not among the files of $TAG"
    fi
fi
# install.sh: the build of the Unix systems (unix-*) and, when a Mac takes another one (an AppImage for Linux, an
# app bundle for macOS), the macos-* set beside it.
if [ -n "${UNIX_KIND:-}" ] || [ -n "${MACOS_KIND:-}" ]; then
    stamp install.sh install.sh "${UNIX_KIND:-}" "${UNIX_PROGRAM:-}" \
        "${UNIX_RELEASE_ASSET:-}" "${UNIX_ROLLING_ASSET:-}" \
        --macos-kind "${MACOS_KIND:-}" --macos-program "${MACOS_PROGRAM:-}" \
        --macos-release-asset "${MACOS_RELEASE_ASSET:-}" --macos-rolling-asset "${MACOS_ROLLING_ASSET:-}"
fi

# The files that stay from the build that is up (KEEP).
local -a recorded=() kept=() gone=()
if [ -n "${LABEL:-}" ]; then
    for name in "${built[@]}"; do
        recorded+=(--file "$stage/$name")
    done
fi
if [ -n "$KEEP" ]; then
    local earlier present
    earlier="$(mktemp -d)"
    present=""
    if release_there "$TAG"; then
        present="$(gh_retry gh release view "$TAG" --repo "$GITHUB_REPOSITORY" --json assets --jq '.assets[].name')"
    fi
    while IFS= read -r name; do
        name="${name%$'\r'}"
        [ -n "$name" ] || continue
        [[ "$name" =~ ^[A-Za-z0-9._-]+$ ]] || fail "the file name $name to keep is not a plain word"
        case "$name" in
            SHA256SUMS | version.json) fail "$name is made here and cannot be kept" ;;
        esac
        [ ! -e "$stage/$name" ] || fail "$name is part of this build and cannot be kept from the earlier one"
        if ! printf '%s\n' "$present" | grep -Fxq -- "$name"; then
            printf '::warning::release-kit publish: nothing to keep, %s has no file %s\n' "$TAG" "$name" >&2
            gone+=(--missing "$name")
            continue
        fi
        gh_retry gh release download "$TAG" --repo "$GITHUB_REPOSITORY" --pattern "$name" --dir "$earlier" --clobber
        kept+=(--kept "$earlier/$name")
    done <<< "$KEEP"
    if [ "${#kept[@]}" -gt 0 ]; then
        printf '%s\n' "$present" | grep -Fxq version.json ||
            fail "the build that is up has no version.json: the commit of the file to keep is not known"
        gh_retry gh release download "$TAG" --repo "$GITHUB_REPOSITORY" --pattern version.json --dir "$earlier" --clobber
        kept+=(--previous "$earlier/version.json")
        # Gone while a publish is under way, or after one that stopped: version.json alone then has to tell.
        if printf '%s\n' "$present" | grep -Fxq SHA256SUMS; then
            gh_retry gh release download "$TAG" --repo "$GITHUB_REPOSITORY" --pattern SHA256SUMS --dir "$earlier" --clobber
            kept+=(--previous-sums "$earlier/SHA256SUMS")
        fi
    fi
fi

# version.json: what a hub reads to tell that this build is newer than the installed one. A built or
# extra file of that name would be shadowed by it, so the name is the kit's.
[ ! -e "$stage/version.json" ] || fail "two files are called version.json (it is made here, not given)"
"$PYTHON" "$KIT/version_json.py" "$stage/version.json" --app "$APP" --channel "$TAG" \
    --version "$VERSION" --commit "$SHA" \
    ${recorded[@]+"${recorded[@]}"} ${kept[@]+"${kept[@]}"} ${gone[@]+"${gone[@]}"} --kept-out "$stage.kept" ||
    fail "cannot write version.json"
[ -z "${earlier:-}" ] || rm -rf "$earlier"

mapfile -t names < <(find "$stage" -mindepth 1 -maxdepth 1 -type f -printf '%f\n' | LC_ALL=C sort)
# "<hash>  <name>" everywhere (sha256sum of Git Bash marks binary mode with "<hash> *<name>").
(cd "$stage" && sha256sum "${names[@]}") | sed 's/^\([0-9a-f]\{64\}\) \*/\1  /' > "$stage.sums"
say "files of $TAG:"
cat "$stage.sums"
if [ -s "$stage.kept" ]; then
    say "kept from the earlier build:"
    cat "$stage.kept"
fi
}

if [ "$STEP" = upload ]; then
    stage="$STAGE"
    [ -d "$stage" ] && [ -f "$stage.sums" ] || fail "nothing staged in $STAGE (run step stage first)"
    mapfile -t names < <(find "$stage" -mindepth 1 -maxdepth 1 -type f -printf '%f\n' | LC_ALL=C sort)
    # The bytes that were attested are the bytes that go up: same names, same hashes.
    mapfile -t listed < <(sed 's/^[0-9a-f]\{64\}  //' "$stage.sums" | LC_ALL=C sort)
    [ "${names[*]}" = "${listed[*]}" ] || fail "the stage $STAGE no longer holds the files of its checksums"
    (cd "$stage" && sha256sum --check --quiet "$stage.sums") || fail "a file in $STAGE changed after it was staged"
else
    stage_files
fi
if [ "$STEP" = stage ]; then
    say "staged in $stage (checksums: $stage.sums)"
    exit 0
fi

# The words of the release page; {tag} in the notes file is the tag (the command to install this release).
notes() {
    if [ -n "$NOTES_FILE" ]; then
        [ -f "$NOTES_FILE" ] || fail "no such notes file: $NOTES_FILE"
        sed "s/{tag}/$TAG/g" "$NOTES_FILE"
    fi
}

# "<name> <commit> <sha256>" of every file that stays from the earlier build.
kept_names=()
if [ -s "$stage.kept" ]; then
    mapfile -t kept_names < <(cut -d' ' -f1 "$stage.kept")
fi

if [ -n "${LABEL:-}" ]; then
    if ! release_there "$TAG"; then
        gh release create "$TAG" --repo "$GITHUB_REPOSITORY" --prerelease --latest=false --target "$SHA" \
            --title "$LABEL (starting)" --notes "The first build of this channel is being made."
    fi
    # No checksums for files that are about to change.
    gh release delete-asset "$TAG" SHA256SUMS --repo "$GITHUB_REPOSITORY" --yes 2>/dev/null || true
    (cd "$stage" && gh_retry gh release upload "$TAG" "${names[@]}" --repo "$GITHUB_REPOSITORY" --clobber)
    # A file of an earlier build that this one no longer has (a renamed asset) would be offered
    # without a checksum: it goes. (The list first, so a failing `gh` stops here.)
    present="$(gh_retry gh release view "$TAG" --repo "$GITHUB_REPOSITORY" --json assets --jq '.assets[].name')"
    while IFS= read -r old; do
        [ -n "$old" ] || continue
        [ "$old" = "SHA256SUMS" ] && continue
        if ! printf '%s\n' "${names[@]}" ${kept_names[@]+"${kept_names[@]}"} | grep -Fxq -- "$old"; then
            say "removing $old (not part of this build)"
            gh release delete-asset "$TAG" "$old" --repo "$GITHUB_REPOSITORY" --yes
        fi
    done <<< "$present"
    for old in ${kept_names[@]+"${kept_names[@]}"}; do
        printf '%s\n' "$present" | grep -Fxq -- "$old" || fail "the file $old to keep is gone from $TAG"
    done
    {
        cat "$stage.sums"
        [ ! -s "$stage.kept" ] || awk '{ print $3 "  " $1 }' "$stage.kept"
    } | LC_ALL=C sort -k2 > "$stage/SHA256SUMS"
    (cd "$stage" && gh_retry gh release upload "$TAG" SHA256SUMS --repo "$GITHUB_REPOSITORY" --clobber)

    # The words of the page, last: only now does it name this commit. The downloads go by the name
    # of the release, not by the commit of its tag; when the tag cannot move (a token without the
    # right to point a ref past a change of .github/workflows), the page still names the commit.
    if ! gh api -X PATCH "repos/$GITHUB_REPOSITORY/git/refs/tags/$TAG" -f sha="$SHA" -F force=true >/dev/null; then
        printf '::warning::release-kit publish: the tag %s could not be moved to %s; the files and the page are of this commit\n' "$TAG" "$SHA" >&2
    fi
    {
        notes
        printf '\nBuilt from commit %s%s%s.\n' '`' "$SHA" '`'
        [ ! -s "$stage.kept" ] ||
            awk '{ print "`" $1 "` was not built this time: it is still the file of commit `" $2 "`." }' "$stage.kept"
    } > "$stage.notes"
    gh_retry gh release edit "$TAG" --repo "$GITHUB_REPOSITORY" --prerelease --latest=false \
        --title "$LABEL (${SHA:0:7})" --notes-file "$stage.notes"
else
    if release_there "$TAG"; then
        draft="$(gh_retry gh release view "$TAG" --repo "$GITHUB_REPOSITORY" --json isDraft --jq .isDraft)"
        [ "$draft" = "true" ] || fail "the release $TAG is published: it is never cut again, make a patch release"
        # A draft of an earlier cut (the tag was set again) gets the words of this one.
        if [ -n "$NOTES_FILE" ]; then
            notes > "$stage.notes"
            gh release edit "$TAG" --repo "$GITHUB_REPOSITORY" --draft --title "$TITLE" --notes-file "$stage.notes"
        else
            gh release edit "$TAG" --repo "$GITHUB_REPOSITORY" --draft --title "$TITLE"
        fi
    else
        notes > "$stage.notes"
        gh release create "$TAG" --repo "$GITHUB_REPOSITORY" --draft --verify-tag --title "$TITLE" \
            --notes-file "$stage.notes"
    fi
    cp "$stage.sums" "$stage/SHA256SUMS"
    (cd "$stage" && gh_retry gh release upload "$TAG" "${names[@]}" SHA256SUMS --repo "$GITHUB_REPOSITORY" --clobber)
fi
rm -f "$stage.sums" "$stage.notes" "$stage.kept"
say "published ${#names[@]} file(s) and SHA256SUMS on $TAG (${#kept_names[@]} kept from an earlier build)"
