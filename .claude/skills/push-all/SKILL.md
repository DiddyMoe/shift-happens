---
name: push-all
description: "Push one exact git refspec for Shift Happens, checking every outgoing commit and folding repairs of failing commits in as fixups until the push succeeds. Use only when the user explicitly requests this workflow; never rewrites pushed history."
argument-hint: "Optional remote, refspec, or constraints"
---

# Push All

## Outcome

Push the current branch to one explicitly resolved remote branch, with commit-all's checks passing on every commit the remote lacks. Each outgoing commit must pass on its own, and a repair committed on top leaves the failing commit outgoing. When the gate fails, repair the cause, commit the repair as a fixup of the commit that failed, fold it in with an autosquash rebase, and gate the rewritten commits, looping until the push succeeds. Rewrite only outgoing commits: never force, rewrite a commit the remote has, or include uncommitted work present at invocation.

A failing gate is work to do, not a reason to stop. The run ends when the remote branch holds the pushed tip, or at a blocker defined under "Stop conditions".

## The gate

This repository has no Git hooks, so nothing checks a push except this gate. Run it from the repository root:

```sh
~/.local/bin/agent-storage run 10 bash .claude/skills/push-all/scripts/gate-outgoing.sh <source> <remote>
```

Where `agent-storage` is not installed, check free space as `AGENTS.md` § Disk space and temporary work describes, then run the script without it.

`gate-outgoing.sh` lists the outgoing commits with `git rev-list --reverse --topo-order refs/heads/<source> --not --remotes=<remote>`. It takes a private copy of the checkout's `.claude/skills/commit-all/scripts/checks.sh` and checks every outgoing commit, parents first, stopping at the first failure. It uses a temporary detached worktree and removes it on exit. A commit also fails when a check changes a tracked file or leaves an untracked file visible to Git.

- Its build folder is `src-tauri/target/push-gate`, separate from the checkout's own. Never point it at the shared folder to save space or time: Cargo goes by file times and can report one checkout as clean on the other's result.
- A commit that passed is recorded under `src-tauri/target/push-gate/passed/`. Each record identifies the exact commit, both shell scripts and the tool versions from `checks.sh --versions`. Records from the previous gate format do not count. After any other change to the tools or environment a check relies on, such as Microsoft's SDK, clear `passed/` and gate the whole range again. Never create, rename or transfer a pass record by hand.
- On failure it prints the end of the log and the log's path. The log stays until you delete it.

### Reuse within a run

Only the script decides when results match. Never skip commits or run checks against the tip alone. A new gate or npm installation starts fresh. A change to a script, lockfile, config, generated notice or unfamiliar path invalidates the group of cached results. Unrecognized package commands or lifecycle hooks use the full checks.

- Prettier uses its content cache. ESLint checks the entire project when its inputs change. The first three required lint runs in a group use `off`, `2` and `4` workers in turn. Later runs use the fastest observed setting. A failed lint blocks the commit.
- For the reviewed build recipe, the gate runs version sync, both TypeScript projects with separate incremental build files, then Vite. Only changes confined to Rust implementation files, the two project docs or application CSS can reuse the full lint and type results. Changes to a shared type invalidate both, including results for unchanged callers.
- Rust formatting and debug Clippy can reuse a pass across application TypeScript, CSS and documentation edits. Release Clippy also requires matching names and contents of the freshly built `dist/` assets. The notices generator always reads the installed licenses. The clean-tree check still runs after all steps.

During the script inspection in step 2, check for new dependencies across these groups, including imports or Rust macros that read files outside their usual directories. If an exclusion in `checks.sh` could hide an input, correct it before gating. Preserve the full rule sets and warning thresholds.

## Authority

Explicit invocation authorizes inspection, repair of every failure that the gate reports during the run, fixup commits of those repairs on the current branch, the step 5 rebase that folds them into the outgoing commits they repair, and the push of the resolved refspec.

Make and commit repairs under `.claude/skills/commit-all/SKILL.md`; read it before the first repair. Its "Commit boundaries", "Commit messages", "Authority" (repair policy and the check-weakening prohibitions), workflow steps 3 to 7, "Staging", and "Recoverable failures" all apply. Four things differ:

- Commit only repairs and the check rewrites they cause. Uncommitted work present at invocation stays uncommitted and out of the push, and failures that come only from that work are not repaired. Stage a repair in such a file as whole, unedited hunks.
- Commit-all never rewrites history. Here each repair is committed with `git commit --fixup=<commit>` and folded in by step 5, because the gate checks the failing commit itself.
- Commit-all repairs every failure its checks report and finishes when a full run passes. Here a pass repairs only what the failing commit introduced, and it is finished when every failure left comes from a later outgoing commit (step 4).
- Commit-all withholds push; this skill authorizes one push of the resolved refspec.

Invocation does not authorize force, tags (a `v*` tag starts a public release), `--all`, `--mirror`, new upstream tracking, `--no-verify`, reset, amend, merge, pull, a rebase or branch update other than step 5's, other branch changes, dependency or version changes, or committing secrets.

## Workflow

1. Inspect branch, upstream, remotes and push URLs, local commits, worktree status, current tracking refs, and repository policy (`AGENTS.md`, `README.md`). Require a complete clone (`git rev-parse --is-shallow-repository` prints `false`) and an attached branch with no active sequencer, no unmerged entries, and nothing staged (`git diff --cached --quiet`), since a repair commit would carry staged work with it. Resolve a single `<source>:<destination>` refspec of short branch names from explicit user intent and configured metadata, with the checked-out branch as source and normally its configured upstream as destination; stop on ambiguity. Note the uncommitted changes present now.
2. Fetch the selected remote and recompute ahead/behind with `git rev-list --left-right --count`. Stop when the source is behind or diverged, or when target protection is uncertain. Review the outgoing commits and their changed file names. Stop on secrets, credentials, signing material (`*.pfx`, `*.p12`, `*.pem`, `*.key`), SQLite databases, exports, backups, or large accidental binaries, and on unsigned commits when repository or user configuration requires signing. The gate runs each commit's own `package.json` scripts, so inspect outgoing changes to those scripts and to the files they run, and confirm that none runs a test.
3. Run the gate. Wait for its exit status, including for a background run. On success, go to step 6. On a failed check, go to step 4. If the storage helper refuses for lack of space or its lock is busy, follow commit-all's "Recoverable failures" and rerun.
4. Read the failed command's output in the log the gate names.
   - Reproduce each failing check in the checkout. The checkout can differ because of later commits, uncommitted work, or its own `node_modules`; the gate's result on the commit decides.
   - Trace each failure to its cause. Repair only failures introduced by the failed commit and rerun the affected checks. Leave failures introduced by later commits for their own turn. Stage no unrelated rewrites. See "Stop conditions" for failures that predate the outgoing range.
   - Follow commit-all steps 3 to 7 with the exceptions above. Use `git commit --fixup=<commit>` targeting the failed commit, one logical change per fixup.
5. Fold the fixups in.
   - Note the branch tip as `<pre>` and the parent of the oldest commit a fixup names as `<base>`. List the outgoing commits again and stop unless the list includes every commit `git rev-list <base>..<pre>` prints, so the rebase rewrites no commit the remote has.
   - Stop if `git rev-list --merges <base>..<pre>` lists a commit, which the rebase would flatten, or if a commit a fixup names shares its subject with another commit in the range, because autosquash attaches a fixup to the first commit with that subject.
   - Add a detached worktree at `<pre>` in the session scratchpad and run `GIT_SEQUENCE_EDITOR=: git -C <worktree> rebase -i --autosquash --no-update-refs <base>`. `--no-update-refs` stops `rebase.updateRefs` from moving other branches. If the rebase stops before it completes, run `git -C <worktree> rebase --abort`, remove the worktree, and stop.
   - Call the result `<rebased>`. Require that `git diff --quiet <pre> <rebased>` succeeds and that no subject in `<base>..<rebased>` starts with `fixup!`. Then move the branch with `git update-ref -m "push-all: fold fixups" refs/heads/<source> <rebased> <pre>`, which leaves the index and working tree as they are, and remove the worktree.
   - Commits up to `<base>` keep their hashes and their pass records. Return to step 2.
6. Confirm that the source branch still points at the last commit the gate passed, then push that exact commit: `git push <remote> <sha>:refs/heads/<destination>`. A non-fast-forward or policy rejection, or an authentication prompt or failure (SSH passphrase, unknown host key), is a stop condition; do not retry it blindly. Retry an unchanged push once after a transient network error.
7. Verify that `git ls-remote <push URL> refs/heads/<destination>` reports the pushed commit, with `<push URL>` from `git remote get-url --push <remote>`, then fetch the remote.

## Stop conditions

Besides the precondition, ambiguity, and history stops in steps 1, 2, 5, and 6, stop only when:

- a repair needs authority this skill or commit-all withholds, or repairs a failure that predates the outgoing range, introduced by a commit the remote already has. A secret in an outgoing commit needs the owner's decision: report it and do not push;
- a gate failure repeats on a rerun of the gate but does not reproduce in the checkout, so no repair can be checked before it is folded in;
- a repair or check rewrite cannot be separated from uncommitted work present at invocation by whole hunks;
- edits other than your repairs and check rewrites appear concurrently;
- an environmental failure persists after the environment is restored (network, system tool, hardware, disk space);
- the same failure recurs after three distinct root-cause repair attempts, including oscillation between two failures.

Before stopping, keep the fixup commits already made (abort an unfinished rebase and remove its worktree), leave blocked changes uncommitted, and record the exact blocker with its command output.

## Completion

Report the remote, refspec, pushed range, and verified tip. Give each repair's fixup message, intent, and target commit, and each rebase's `<pre>` tip for recovery. Summarize consecutive gate passes by range and count. List failures, retries, excluded work, and any blocker or unresolved authentication or policy state. Never claim a push without push output and step 7 verification.

When both skills were requested, include commit-all's results in this report. Use final hashes after any rebase, describe each change once, and distinguish local commits from verified pushes.

Once a failure is repaired, delete the `job-*` folders this run left in the scratch volume, and no others. Report the size of `src-tauri/target` when it passes the limit in `AGENTS.md`.

## Claude Code execution

- Run only on explicit invocation. Follow `AGENTS.md`: the gate is static checks and builds only; never add or run tests.
- Run Git, the gate, and the push in the parent; delegate repairs only as commit-all's "Claude Code execution" allows.
- Run the gate with `run_in_background` and wait for its exit status. Report completed commits, reused checks and the gate's ETA from the last five fresh passes. Early estimates can vary with the mix of edits and ESLint worker selection. The ETA excludes future repairs and retries.
- If either gate script changes during a run, restart under the updated scripts before pushing. Let the old job exit and release its storage lock before starting another. Recheck the source tip, fetched refs and uncommitted work. Keep existing commits and pass records intact. Never force a match between gate versions.
- After compaction or interruption, check the background job and its output first, and wait for a running job instead of starting a duplicate. Recheck `git status`, the outgoing range, `passed/`, the branch reflog, and `git worktree list` for an unfinished step 5, then resume from step 2. Commits that already passed are skipped.
