#!/usr/bin/env bash
# One commit of a repository into a folder of the workspace, with few git calls (action.yml beside this says why).
#
# Two ways to end early, both exit 1 with a line on stderr. A folder it is not safe to write in: the action ends red,
# because actions/checkout would empty that folder. A doubt: the action runs actions/checkout. It does so only after this
# script said path_ok, so whatever ends the script before that (also an error nobody thought of) is red as well.
set -euo pipefail

output() { if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "$1" >>"$GITHUB_OUTPUT"; fi; }

doubt() {
    echo "lean checkout: $1; the full checkout follows" >&2
    exit 1
}

unsafe() {
    echo "lean checkout: $1; nothing is checked out" >&2
    exit 1
}

lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

# The folder comes first, before any doubt and before the first call of git.
path="${CHECKOUT_PATH:-}"
cd "${GITHUB_WORKSPACE:?}"
if [ -n "$path" ]; then
    [[ "$path" =~ ^[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*$ ]] || unsafe "the path '$path' is none this takes"
    # Windows drops a dot at the end of a name: `.git.` is `.git`, `..` leaves the workspace.
    case "/$(lower "$path")/" in *./* | */.git/*) unsafe "the path '$path' leaves the workspace or is git's own" ;; esac
    IFS=/ read -ra parts <<<"$path"
    for part in "${parts[@]}"; do
        # A link or a junction on the way: the work below would be done somewhere else.
        if [ -L "$part" ]; then unsafe "'$path' leads out of the workspace"; fi
        mkdir -p "$part"
        cd "$part"
    done
fi
if [ -L .git ]; then unsafe ".git is a link"; fi
output path_ok=true

# What the job may have said to git of a repository of its own (GIT_DIR, GIT_INDEX_FILE, ...).
while IFS= read -r name; do unset "$name"; done < <(git rev-parse --local-env-vars | tr -d '\r')
unset GIT_NAMESPACE
# Never a question, no hook of the machine or of the folder, and the pointers of LFS as actions/checkout leaves them.
export GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=Never GIT_LFS_SKIP_SMUDGE=1
git() { command git -c core.hooksPath=/dev/null -c gc.auto=0 -c advice.detachedHead=false "$@"; }

repository="${CHECKOUT_REPOSITORY:?}"
ref="${CHECKOUT_REF:-}"
token="${CHECKOUT_TOKEN:-}"
unset CHECKOUT_TOKEN
[[ "$repository" =~ ^[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+$ && "$repository" != */. && "$repository" != */.. ]] ||
    doubt "'$repository' is not owner/name"
if [ -z "$ref" ]; then
    if [ "$(lower "$repository")" = "$(lower "${GITHUB_REPOSITORY:?}")" ]; then ref="${GITHUB_SHA:?}"; else ref=HEAD; fi
fi
[[ "$ref" =~ ^[A-Za-z0-9_][A-Za-z0-9_./-]*$ ]] || doubt "the ref '$ref' is none this takes"

keep=()
while IFS= read -r folder; do
    folder="${folder%$'\r'}"
    [ -n "$folder" ] || continue
    [[ "$folder" =~ ^[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*/$ ]] || doubt "'$folder' in keep is no 'folder/'"
    # From the top of the folder: only `target/`, not every folder of that name.
    keep+=(-e "/$folder")
done <<<"${CHECKOUT_KEEP:-}"

url="${GITHUB_SERVER_URL:?}/$repository"
# This folder and no other: without these a folder that holds no repository would have git take the one above it.
export GIT_DIR=.git GIT_WORK_TREE=.
if [ -e .git ]; then
    if [ ! -d .git ] || [ -e .git/commondir ]; then doubt ".git is no repository of its own"; fi
    held="$(git config --local --get-all remote.origin.url | tr -d '\r')" || doubt "the folder holds no known repository"
    [ "$(lower "$held")" = "$(lower "$url")" ] || doubt "the folder holds another repository"
    # Its objects are of use, what an earlier job set up is not: a sparse checkout, a filter, a worktree elsewhere.
    rm -f .git/config .git/config.worktree .git/info/sparse-checkout .git/info/exclude .git/info/attributes
fi
git init -q
git config --local remote.origin.url "$url"

# The token goes to git in the environment, of these calls only: not in an argument, which other programs see, and not
# into a file. The empty value first drops a header some configuration of the runner holds; GitHub refuses two.
fetch() (
    if [ -n "$token" ]; then
        export GIT_CONFIG_COUNT=2
        export GIT_CONFIG_KEY_0="http.$GITHUB_SERVER_URL/.extraheader" GIT_CONFIG_VALUE_0=""
        export GIT_CONFIG_KEY_1="$GIT_CONFIG_KEY_0" GIT_CONFIG_VALUE_1="AUTHORIZATION: basic $basic"
    fi
    git -c protocol.version=2 fetch -q --no-tags --depth 1 origin "$1"
)
if [ -n "$token" ]; then
    basic="$(printf 'x-access-token:%s' "$token" | base64 | tr -d '\r\n')"
    echo "::add-mask::$basic"
fi
if [[ "$ref" =~ ^[0-9a-f]{40}$ || "$ref" = HEAD || "$ref" = refs/* ]]; then
    fetch "$ref" || doubt "'$ref' could not be fetched"
else
    # The branch before the tag of the same name, as actions/checkout; `git fetch` alone would take the tag.
    fetch "refs/heads/$ref" 2>/dev/null || fetch "refs/tags/$ref" || doubt "'$ref' could not be fetched"
fi
commit="$(git rev-parse --verify 'FETCH_HEAD^{commit}' | tr -d '\r')" || doubt "'$ref' is no commit"
if [[ "$ref" =~ ^[0-9a-f]{40}$ ]] && [ "$commit" != "$ref" ]; then doubt "asked for $ref, got $commit"; fi

# Files a sparse checkout left out are marked in the index, and stay out as long as they are.
if git ls-files -v | grep -q '^[a-zS] '; then rm -f .git/index; fi
# A link or a junction where the repository has a folder: git would write and delete through it. Only the link goes.
unlink_folder() {
    if [ -L "$1" ]; then
        rm -- "$1"
        echo "lean checkout: took away the link $1"
    fi
}
while IFS= read -r -d '' folder; do unlink_folder "$folder"; done < <(git ls-tree -rdz --name-only "$commit")
last=""
while IFS= read -r -d '' file; do
    folder="${file%/*}"
    if [ "$folder" = "$file" ] || [ "$folder" = "$last" ]; then continue; fi
    last="$folder"
    IFS=/ read -ra parts <<<"$folder"
    at=""
    for part in "${parts[@]}"; do
        at="$at$part"
        unlink_folder "$at"
        at="$at/"
    done
done < <(git ls-files -z)

git checkout -q --force --detach "$commit" || doubt "$commit could not be checked out"
# Git Bash would make a Windows path of the slash in front, and git would keep nothing.
MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' git clean -ffdxq ${keep[@]+"${keep[@]}"} || doubt "the folder could not be cleaned"
output lean=true
echo "lean checkout: $repository ${commit:0:12}${path:+ in $path}"
