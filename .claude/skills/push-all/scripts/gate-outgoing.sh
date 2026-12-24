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

work=$(mktemp -d "${TMPDIR:-/tmp}/push-gate.XXXXXX")
worktree=$work/worktree
log=$work/gate.log
clean_up() {
    if [[ -e $worktree ]]; then git -C "$repo" worktree remove --force "$worktree"; fi
    # A failed gate leaves its log behind for the repair.
    if [[ ! -s $log ]]; then rm -rf -- "$work"; fi
}
trap clean_up EXIT

# Freeze the check script for the run, including the version query. A later
# edit to either script requires new evidence, even on a previously passed SHA.
cp "$checks" "$work/checks.sh"
passed=$CARGO_TARGET_DIR/passed
mkdir -p "$passed"
versions=$(bash "$work/checks.sh" --versions)
tools=$({ sha256sum < "$0" && sha256sum < "$work/checks.sh" && printf '%s\n' "$versions"; } | sha256sum)
tools=${tools%% *}
stamp() { printf '%s/%s-%s' "$passed" "$1" "$tools"; }
remaining=0
for commit in "${commits[@]}"; do
    if [[ ! -f $(stamp "$commit") ]]; then remaining=$((remaining + 1)); fi
done
printf '%d outgoing, %d cached, %d to check\n' "${#commits[@]}" "$((${#commits[@]} - remaining))" "$remaining"

gate() {
    cd "$worktree" || return
    if ! cat package.json package-lock.json | cmp -s - "$work/installed"; then
        npm ci --ignore-scripts --prefer-offline --no-audit --no-fund || return
        cat package.json package-lock.json >"$work/installed" || return
        # A reinstall starts a new cache even if a later commit reverts the lockfile.
        mktemp -d "$work/cache.XXXXXX" >"$work/current-cache" || return
    fi
    bash "$work/checks.sh" --gate "$(<"$work/current-cache")" || return
    # Every commit, including one with reused checks, must contain all outputs.
    local changes
    changes=$(git status --porcelain --untracked-files=all) || return
    if [[ -n $changes ]]; then
        printf '\nThe checks changed files that the commit should already contain:\n%s\n' "$changes"
        git --no-pager diff --stat
        return 1
    fi
}

# Report a moving average of the last five fresh passes. Already passed
# commits take no part in either the estimate or the remaining count.
durations=()
total=0
for i in "${!commits[@]}"; do
    commit=${commits[i]}
    printf '[%d/%d] %s\n' "$((i + 1))" "${#commits[@]}" "$(git log -1 --format='%h %s' "$commit")"
    record=$(stamp "$commit")
    if [[ -f $record ]]; then
        echo "  already passed"
        continue
    fi
    start=$SECONDS
    if [[ -e $worktree ]]; then
        git -C "$worktree" checkout --quiet --force --detach "$commit"
        git -C "$worktree" clean -qffdx -e /node_modules
    else
        git worktree add --quiet --detach "$worktree" "$commit"
    fi
    status=0
    # Progress goes to the caller on fd 3. Keep command output in the log.
    (gate) 3>&1 >"$log" 2>&1 </dev/null || status=$?
    if ((status != 0)); then
        tail -n 40 "$log"
        printf '  failed on %s after %ds. Full output: %s\n' "$commit" "$((SECONDS - start))" "$log"
        exit 1
    fi
    touch "$record"
    : >"$log"
    elapsed=$((SECONDS - start))
    durations+=("$elapsed")
    total=$((total + elapsed))
    if ((${#durations[@]} > 5)); then
        total=$((total - durations[0]))
        durations=("${durations[@]:1}")
    fi
    remaining=$((remaining - 1))
    eta=$((total * remaining / ${#durations[@]}))
    printf '  passed in %ds | last %d avg %ds | %d left | ETA %dh %02dm %02ds\n' \
        "$elapsed" "${#durations[@]}" "$((total / ${#durations[@]}))" "$remaining" \
        "$((eta / 3600))" "$((eta / 60 % 60))" "$((eta % 60))"
done
printf 'Passed %d outgoing commits through %s\n' "${#commits[@]}" "${commits[-1]}"
