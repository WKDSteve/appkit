# shellcheck shell=bash
# release-kit/gh.sh: the calls of gh that publish.sh and prepare.sh share. Sourced, not run; the caller defines
# `fail` (says why and ends the script).

# How often a call that GitHub answered with a passing error (a 5xx, a timeout) is made, and the wait before the next
# one (it grows: GH_WAIT, 2 * GH_WAIT, ...).
GH_TRIES="${GH_TRIES:-4}"
GH_WAIT="${GH_WAIT:-10}"
[[ "$GH_TRIES" =~ ^[1-9][0-9]*$ ]] || fail "GH_TRIES must be a number above 0, got '$GH_TRIES'"
[[ "$GH_WAIT" =~ ^[0-9]+$ ]] || fail "GH_WAIT must be a number, got '$GH_WAIT'"

# Run a `gh` call again when GitHub's answer says it may pass (an HTTP 5xx, a timeout, a dropped connection), up to
# GH_TRIES times; any other failure (a 4xx, a missing file) ends it at once. Only for calls that are safe to repeat:
# an upload with --clobber, reading the asset list, editing the page. A 504 on the upload of SHA256SUMS once left a
# rolling build without checksums, and with the CI red no later run came to heal it.
gh_retry() {
    local attempt=1 rc err
    err="$(mktemp)"
    while :; do
        if "$@" 2> "$err"; then
            cat "$err" >&2
            rm -f "$err"
            return 0
        else
            rc=$?
        fi
        cat "$err" >&2
        if [ "$attempt" -ge "$GH_TRIES" ] ||
            ! grep -Eqi 'HTTP 5[0-9][0-9]|time[d ]?out|connection reset|unexpected EOF|TLS handshake' "$err"; then
            rm -f "$err"
            return "$rc"
        fi
        # stderr: a caller may be reading the call's stdout (the asset list)
        printf '%s\n' "GitHub answered with a passing error (attempt $attempt of $GH_TRIES): trying again in $((GH_WAIT * attempt)) s" >&2
        sleep "$((GH_WAIT * attempt))"
        attempt=$((attempt + 1))
    done
}

# Is the release $1 there? 0 yes, 1 no. A question that failed is no "no": a create after it ran into the release that
# was there ("HTTP 422: tag_name already exists", 2026-12-26), and for a published release it would have made a second
# draft. Only gh's "release not found" says no; anything else ends the script with gh's own words.
release_there() {
    local said
    if said="$(gh_retry gh release view "$1" --repo "$GITHUB_REPOSITORY" --json isDraft 2>&1 >/dev/null)"; then
        # what an attempt before the last one said is not lost
        [ -z "$said" ] || printf '%s\n' "$said" >&2
        return 0
    fi
    case "$said" in
        *"release not found"*) return 1 ;;
    esac
    fail "cannot tell whether the release $1 is there: $said"
}
