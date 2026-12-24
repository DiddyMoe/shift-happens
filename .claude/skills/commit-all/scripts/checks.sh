#!/usr/bin/env bash
# The formatting, type, lint, build and Clippy checks that commit-all and push-all
# rely on. Nothing here runs tests, and no test command may be added (AGENTS.md).
#
# Usage: checks.sh             check the repository in the current directory
#        checks.sh --versions  print the versions of the tools the checks use
#
# gate-outgoing.sh supplies --gate and a private directory for this run.
# Every check runs even when an earlier one fails, so one pass shows everything
# that needs repair.
set -euo pipefail

# Agent shells often start without the PATH entries an interactive setup adds.
command -v cargo >/dev/null || PATH="$HOME/.cargo/bin:$PATH"

tools=(node npm cargo rustc rustfmt "cargo clippy")
clippy=(cargo clippy)
if [[ $(uname -s) == Linux ]]; then
    # Plain Clippy would check a Linux build of this Windows app.
    tools+=("cargo xwin" clang)
    clippy=(cargo xwin clippy)
    export XWIN_CACHE_DIR="$HOME/.cache/shifthappens-xwin" XWIN_ARCH=x86_64
    # cargo-xwin needs LLVM's tools under their plain names. Ubuntu's packages keep
    # those in a versioned folder, as does a copy unpacked under ~/.local/opt.
    if ! command -v llvm-ar >/dev/null; then
        for bin in /usr/lib/llvm-*/bin "$HOME"/.local/opt/llvm-*/usr/lib/llvm-*/bin; do
            if [[ -x $bin/llvm-ar ]]; then PATH="$bin:$PATH"; fi
        done
    fi
fi

if [[ ${1-} == --versions ]]; then
    for tool in "${tools[@]}"; do $tool --version; done
    exit
fi

app=(--manifest-path src-tauri/Cargo.toml --locked --target x86_64-pc-windows-msvc)
failed=()
cache=
if [[ ${1-} == --gate ]]; then
    cache=${2:?missing gate cache}
    [[ -d $cache ]] || exit 1
elif (($#)); then
    echo "Unknown check option: $1" >&2
    exit 2
fi

# A successful entry is reusable only in this detached worktree and installation.
# The gate stops on failure or a dirty tree before any following commit.
check() {
    local label=$1 key=$2 start=$SECONDS
    shift 2
    if [[ -n $key && -f $cache/$label-$key ]]; then
        printf '  %s: cache hit\n' "$label" >&3
        return 0
    fi
    printf '\n==> %s\n' "$*"
    if "$@"; then
        if [[ -n $key ]]; then touch "$cache/$label-$key"; fi
        printf '  %s: %ds\n' "$label" "$((SECONDS - start))" >&3
    else
        failed+=("$*")
        printf '  %s: failed after %ds\n' "$label" "$((SECONDS - start))" >&3
    fi
}

# Use the whole index except for known non-inputs. A new config, lockfile,
# generated notice, script or unfamiliar path invalidates the result.
inputs() {
    git ls-files --stage -z -- . "$@" | sha256sum | cut -d' ' -f1
}

# Time required lint passes, never additional runs. Once all three settings
# have succeeded, use the fastest for the remaining commits in this group.
lint_project() {
    local workers samples start=$SECONDS
    samples=$(wc -l < "$cache/lint-times") || return
    case $samples in
        0) workers=off ;;
        1) workers=2 ;;
        2) workers=4 ;;
        *) workers=$(sort -ns "$cache/lint-times" | head -1 | cut -d' ' -f2) || return ;;
    esac
    printf '  ESLint concurrency: %s\n' "$workers" >&3
    npm run lint -- --concurrency "$workers" || return
    if ((samples < 3)); then
        printf '%d %s\n' "$((SECONDS - start))" "$workers" >> "$cache/lint-times"
    fi
}

# Only expand the reviewed npm commands. Preserve changed recipes, lifecycle
# hooks and old commits by falling back to the complete package scripts.
recipe=$(node -p '
    const s = require("./package.json").scripts;
    const expected = {
        "format:check": "prettier --check .",
        typecheck: "tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json",
        lint: "eslint . --max-warnings 0",
        "rust:fmt": "cargo fmt --manifest-path src-tauri/Cargo.toml --check",
        build: "node scripts/sync-version.mjs && npm run typecheck && vite build"
    };
    Object.keys(expected).every(k => s[k] === expected[k] && !s["pre"+k] && !s["post"+k])
        && require("./package.json").devDependencies?.eslint?.startsWith("10.")
        ? "known" : "full"
')
if [[ -z $cache ]]; then exec 3>&1; fi
rust=
frontend=
if [[ -n $cache && $recipe == known ]]; then
    # Keep incremental state outside git clean's reach. Start fresh when
    # anything other than application sources or documentation changes.
    ui=(':(exclude,glob)src/**/*.ts' ':(exclude,glob)src/**/*.tsx' ':(exclude,glob)src/**/*.css')
    backend=(':(exclude,glob)src-tauri/src/**/*.rs')
    docs=(':(exclude)README.md' ':(exclude)docs/technical-reference.md')
    group=$(inputs "${ui[@]}" "${backend[@]}" "${docs[@]}")
    cache=$cache/$group
    mkdir -p "$cache"
    touch "$cache/lint-times"
    frontend=$(inputs "${backend[@]}" "${docs[@]}" ':(exclude,glob)src/**/*.css')
    rust=$(inputs "${ui[@]}" "${docs[@]}")
    check prettier '' npm run format:check -- --cache --cache-strategy content --cache-location "$cache/prettier"
    check lint "$frontend" lint_project
else
    check prettier '' npm run format:check
    if [[ $recipe != known ]]; then check types '' npm run typecheck; fi
    check lint '' npm run lint
fi
check rustfmt "$rust" npm run rust:fmt
check debug "$rust" "${clippy[@]}" "${app[@]}" --bins --lib -- -D warnings

# Version sync only writes Cargo files. Always build fresh assets for release
# Clippy. Keep both TypeScript projects independent so each reports failures.
if [[ -n $frontend ]]; then
    check sync '' node scripts/sync-version.mjs
    for project in tsconfig tsconfig.node; do
        check "$project" "$frontend" node_modules/.bin/tsc --noEmit -p "$project.json" \
            --incremental --tsBuildInfoFile "$cache/$project.tsbuildinfo"
    done
    check vite '' node_modules/.bin/vite build
else
    before=${#failed[@]}
    check build '' npm run build
    # If sync failed, the build may never have reached the compiler.
    if [[ $recipe == known && ${#failed[@]} != "$before" ]]; then check types '' npm run typecheck; fi
fi
release=
if [[ -n $rust && -d dist && ${#failed[@]} == 0 ]]; then
    # The Tauri macro embeds the file names and contents, including assets
    # discovered by Tailwind outside src/. Compare the actual build output.
    assets=$(find dist -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum)
    release=$rust-${assets%% *}
fi
check release "$release" "${clippy[@]}" "${app[@]}" --release --features tauri/custom-protocol --bins --lib -- -D warnings
# The generator reads installed license files outside Git. Regenerate and
# let the gate compare its output against the commit on every pass.
check notices '' npm run notices

if ((${#failed[@]})); then
    printf '\nFailed checks:\n'
    printf '  %s\n' "${failed[@]}"
    exit 1
fi
printf '\nAll checks passed.\n'
