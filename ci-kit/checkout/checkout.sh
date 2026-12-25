#!/usr/bin/env bash
# One commit of a repository into a folder of the workspace, with few git calls (action.yml beside this says why).
# Exit 1 with a line on stderr at the first doubt, before anything is cleaned: the action runs actions/checkout then.
set -euo pipefail

doubt() {
    echo "lean checkout: $1; the full checkout follows" >&2
    exit 1
}

repository="${CHECKOUT_REPOSITORY:?}"
ref="${CHECKOUT_REF:-}"
path="${CHECKOUT_PATH:-}"
[[ "$repository" =~ ^[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+$ && "$repository" != */. && "$repository" != */.. ]] ||
    doubt "'$repository' is not owner/name"
if [ -z "$ref" ]; then
    if [ "$repository" = "${GITHUB_REPOSITORY:?}" ]; then ref="${GITHUB_SHA:?}"; else ref=HEAD; fi
fi
[[ "$ref" =~ ^[A-Za-z0-9_][A-Za-z0-9_./-]*$ ]] || doubt "the ref '$ref' is none this takes"
[[ -z "$path" || "$path" =~ ^[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*$ ]] || doubt "the path '$path' is none this takes"
case "/$path/" in */../* | */./* | */.git/*) doubt "the path '$path' leaves the workspace or is git's own" ;; esac

keep=()
while IFS= read -r folder; do
    folder="${folder%$'\r'}"
    [ -n "$folder" ] || continue
    # Never with a slash in front: Git Bash makes a Windows path of it and git then keeps nothing.
    [[ "$folder" =~ ^[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*/$ ]] || doubt "'$folder' in keep is no 'folder/'"
    keep+=(-e "$folder")
done <<<"${CHECKOUT_KEEP:-}"

cd "${GITHUB_WORKSPACE:?}"
workspace="$(pwd -P)"
if [ -n "$path" ]; then
    mkdir -p "$path"
    cd "$path"
    # A link or a junction on the way would have the cleaning below work somewhere else.
    [ "$(pwd -P)" = "$workspace/$path" ] || doubt "'$path' leads out of the workspace"
fi

url="${GITHUB_SERVER_URL:?}/$repository"
# This folder and no other: without these a folder that holds no repository would have git take the one above it.
export GIT_DIR=.git GIT_WORK_TREE=.
if [ -e .git ]; then
    if [ -L .git ] || [ ! -d .git ]; then doubt ".git is no folder"; fi
    [ "$(git config --local --get-all remote.origin.url)" = "$url" ] || doubt "the folder holds another repository"
else
    git init -q
    git config --local remote.origin.url "$url"
fi

# The token goes to git in the environment: not in an argument, which other programs see, and not into a file. The empty
# value first drops a header some configuration of the runner holds; two of them are refused by GitHub.
if [ -n "${CHECKOUT_TOKEN:-}" ]; then
    basic="$(printf 'x-access-token:%s' "$CHECKOUT_TOKEN" | base64 | tr -d '\r\n')"
    echo "::add-mask::$basic"
    export GIT_CONFIG_COUNT=2
    export GIT_CONFIG_KEY_0="http.$GITHUB_SERVER_URL/.extraheader" GIT_CONFIG_VALUE_0=""
    export GIT_CONFIG_KEY_1="$GIT_CONFIG_KEY_0" GIT_CONFIG_VALUE_1="AUTHORIZATION: basic $basic"
fi
export GIT_TERMINAL_PROMPT=0
git -c protocol.version=2 -c gc.auto=0 fetch -q --no-tags --depth 1 origin "$ref" || doubt "'$ref' could not be fetched"
unset GIT_CONFIG_COUNT CHECKOUT_TOKEN

commit="$(git rev-parse --verify 'FETCH_HEAD^{commit}')"
if [[ "$ref" =~ ^[0-9a-f]{40}$ ]] && [ "$commit" != "$ref" ]; then doubt "asked for $ref, got $commit"; fi
git -c advice.detachedHead=false checkout -q --force --detach "$commit" || doubt "$commit could not be checked out"

git clean -ffdxq ${keep[@]+"${keep[@]}"} || doubt "the folder could not be cleaned"
echo "lean checkout: $repository ${commit:0:12}${path:+ in $path}"
