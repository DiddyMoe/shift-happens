# Instructions for ChatGPT models

These instructions apply to all work in this repository, including its
subdirectories. ChatGPT models and other coding agents must verify their work
directly without creating or running tests.

## Development database and versions

- This program is still under construction. Its current local application
  database is disposable; coding agents may delete and recreate it as needed to
  implement and directly verify the program, without asking for permission again.
- Recreate development data through the canonical database startup and existing
  embedded schema. Close application/database handles before removing the main
  database and its SQLite sidecars.
- Keep the application version and current schema/migration versions unchanged
  when resetting development data. A reset is not an application upgrade and
  does not require a new migration or a database-preservation workflow.
- This authorization does not change the no-tests policy below.

## Disk space and temporary work

Under WSL, the Linux disk is one file on the Windows `C:` drive. WSL can report
hundreds of GiB free while `C:` is nearly full, and when that file can no longer
grow, writes fail and Windows can stop WSL. Always measure both.

### Before disk-heavy work

Disk-heavy work here means `npm ci`, any Cargo build or Clippy run,
`npm run dev`, the `npm run tauri:*` scripts, installers, downloads, clones and
new worktrees.

- Measure free space on `C:`, on the WSL disk and on the drive that receives the
  output: `df -h / /mnt/c .`, or `~/.local/bin/agent-storage status` where it is
  installed. On native Windows, check the system drive and the checkout's drive.
  The helper's command hook does not recognise `cargo xwin`, `cargo clippy` or
  Tauri commands, so check before those yourself.
- Subtract what the job can add at its peak, including temporary copies and other
  running jobs. A first push gate adds about 3 GiB and a first Windows build about
  6 GiB; allow 10 GiB for either. A repeat run usually adds less than 1 GiB.
- Below 150 GiB free on `C:`, tell the user.
- Do not start a job that would leave less than 100 GiB free on `C:`, or less than
  10 GiB on the WSL disk or the output drive.
- Below 75 GiB free on `C:`, pause writes at a safe point, keep the work and
  recover space first. Small edits and diagnostics may continue.
- If you cannot measure free space, do not start the job, and say why.
- Measure again during long jobs and before each large write.
- Never fill a disk to zero it, and never force WSL to shut down.

### What uses space here

- `src-tauri/target/` is by far the largest. Keep it under 15 GiB, including
  `push-gate/`, the push gate's own build folder. Above that, make sure no build
  or `tauri dev` is using it, then run
  `cargo clean --manifest-path src-tauri/Cargo.toml`. The next build is a cold one.
- `node_modules/`, `dist/` and `src-tauri/gen/` can be recreated.
- `~/.cache/shifthappens-xwin` holds Microsoft's SDK. Keep it: replacing it means
  another download.
- `~/.npm` and `~/.cargo/registry` are shared with other projects. Leave them
  alone.

### While working

- Run heavy jobs one at a time, and reuse a suitable checkout before creating
  another. Keep at most two temporary worktrees across all running agents.
- Do not copy `node_modules/`, `src-tauri/target/` or a cache to another place.
- Never point two checkouts at the same `CARGO_TARGET_DIR` to save space. Cargo
  goes by file times, so it can report one checkout as clean on the other's
  result.
- Run disposable jobs with `~/.local/bin/agent-storage run <peak GiB> <command>`
  where it is installed. It refuses to start without enough space and sends
  temporary files to a 20 GiB scratch volume shared with other projects. It runs
  one job at a time, so when its lock is busy, wait and run it again.
- Keep results that must last outside scratch space. When an expected location is
  missing, stop and report it; do not quietly write to `C:` instead.

### Cleaning up

- Remove your own temporary copies once the work is checked, and your own finished
  worktrees with `git worktree remove` after checking them for untracked, ignored
  and unmerged work.
- Keep other sessions' files and branches, source, backups, exports, chat histories
  and the evidence of failed runs. Never delete something only because it is old.
- Finish by measuring what is actually in use, and report any large leftovers.

## No tests

- Do not create, generate, add, modify, or extend tests of any kind. This includes
  unit, integration, end-to-end, regression, smoke, snapshot, and property-based
  tests.
- Do not create test files, test suites, test fixtures, mocks, snapshots, test
  configurations, or testing framework dependencies.
- Do not run tests, test runners, coverage commands, or automated test suites,
  including existing tests.
- Do not disguise tests as temporary scripts, inline assertions, validation
  harnesses, examples with automated pass/fail checks, or evaluation scripts.
- Before running a package script, build, CI task, or other command, inspect its
  definition and relevant dependencies to ensure it does not invoke tests.
  If you cannot establish that it avoids tests, do not run it.
- Leave existing test assets in place. This policy does not authorize deleting
  tests or disabling existing CI workflows.

## Direct verification is required

For every change, perform the following verification yourself:

1. Read the affected files and relevant callers, configuration, and dependencies
   to understand the intended behavior and constraints.
2. Inspect the actual changes for correctness, completeness, consistency with
   repository conventions, and unintended effects.
3. Trace the affected behavior through the code. Examine relevant normal paths,
   edge cases, and error handling, and explain why the change meets the request.
4. Where the environment permits, exercise the affected behavior directly using
   the application, browser, CLI, or API and inspect the observed results. Keep
   these checks manual and specific to the change; do not turn them into an
   automated test or reusable testing artifact.
5. Builds, linters, format checks, and static type checks are allowed when their
   command definitions have been checked and they do not execute tests. These
   checks supplement direct inspection and do not replace it.
6. Fix any issues found, then directly recheck the affected behavior.

If runtime verification is unavailable, perform the inspection and code tracing
that are possible and state exactly what remains unverified. Never claim that
reasoning about behavior is evidence that it ran successfully.

## ChatGPT working habits

- Treat requests to "verify," "validate," or "check" as requests for direct
  verification under this policy, not permission to create or run tests.
- Do not follow a habitual code-then-tests workflow or use test-driven development.
- Do not delegate prohibited test work to another model, tool, or service.
- In the final response, briefly describe the change, the direct verification
  performed, and any remaining uncertainty.
