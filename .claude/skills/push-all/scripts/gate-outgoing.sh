#!/usr/bin/env bash
# Runs commit-all's checks on every commit the remote lacks, parents first, and
# stops at the first commit that fails. Nothing here runs tests (AGENTS.md).
#
# Usage: gate-outgoing.sh <source branch> <remote>
# Run from the repository root after push-all has resolved the target and fetched it.
set -euo pipefail

source_branch=${1:?source branch required}
remote=${2:?remote required}

repo=$(git rev-parse --show-toplevel)
checks=$repo/.claude/skills/commit-all/scripts/checks.sh
outgoing=$(git rev-list --reverse --topo-order "refs/heads/$source_branch" --not --remotes="$remote")
if [[ -z $outgoing ]]; then
    echo "No outgoing commits to gate."
    exit 0
fi
mapfile -t commits <<<"$outgoing"

# Cargo decides what to rebuild from file times, not from which checkout a file
# belongs to. With one build folder for both, a checkout could pass on the other's
# result, so the gate has its own. It sits in target/, where `cargo clean` finds it.
export CARGO_TARGET_DIR=$repo/src-tauri/target/push-gate CARGO_INCREMENTAL=0

# A commit that passed is not checked again until the checks or the tools change.
passed=$CARGO_TARGET_DIR/passed
mkdir -p "$passed"
tools=$({ cat "$checks" && bash "$checks" --versions; } | sha256sum)
tools=${tools:0:16}

work=$(mktemp -d "${TMPDIR:-/tmp}/push-gate.XXXXXX")
worktree=$work/worktree
log=$work/gate.log
clean_up() {
    if [[ -e $worktree ]]; then git -C "$repo" worktree remove --force "$worktree"; fi
    # A failed gate leaves its log behind for the repair.
    if [[ ! -s $log ]]; then rm -rf -- "$work"; fi
}
trap clean_up EXIT

gate() {
    cd "$worktree" || return
    if ! cat package.json package-lock.json | cmp -s - "$work/installed"; then
        npm ci --ignore-scripts --prefer-offline --no-audit --no-fund || return
        cat package.json package-lock.json >"$work/installed"
    fi
    bash "$checks" || return
    # A check that rewrote a file did not check the commit as it stands.
    local changes
    changes=$(git status --porcelain --untracked-files=all) || return
    if [[ -n $changes ]]; then
        printf '\nThe checks changed files that the commit should already contain:\n%s\n' "$changes"
        git --no-pager diff --stat
        return 1
    fi
}

for i in "${!commits[@]}"; do
    commit=${commits[i]}
    printf '[%d/%d] %s\n' "$((i + 1))" "${#commits[@]}" "$(git log -1 --format='%h %s' "$commit")"
    stamp=$passed/$commit-$tools
    if [[ -e $stamp ]]; then
        echo "  already passed"
        continue
    fi
    if [[ -e $worktree ]]; then
        git -C "$worktree" checkout --quiet --force --detach "$commit"
        git -C "$worktree" clean -qffdx -e /node_modules
    else
        git worktree add --quiet --detach "$worktree" "$commit"
    fi
    start=$SECONDS
    status=0
    (gate) >"$log" 2>&1 </dev/null || status=$?
    if ((status != 0)); then
        tail -n 40 "$log"
        printf '  failed on %s after %ds. Full output: %s\n' "$commit" "$((SECONDS - start))" "$log"
        exit 1
    fi
    touch "$stamp"
    : >"$log"
    printf '  passed in %ds\n' "$((SECONDS - start))"
done
