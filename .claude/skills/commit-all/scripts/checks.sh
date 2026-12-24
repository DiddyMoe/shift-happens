#!/usr/bin/env bash
# The formatting, type, lint, build and Clippy checks that commit-all and push-all
# rely on. Nothing here runs tests, and no test command may be added (AGENTS.md).
#
# Usage: checks.sh             check the repository in the current directory
#        checks.sh --versions  print the versions of the tools the checks use
#
# Every check runs even when an earlier one fails, so one pass shows everything
# that needs repair.
set -euo pipefail

# Agent shells often start without the PATH entries an interactive setup adds.
command -v cargo >/dev/null || PATH="$HOME/.cargo/bin:$PATH"

tools=(node npm cargo "cargo clippy")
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
check() {
    printf '\n==> %s\n' "$*"
    "$@" || failed+=("$*")
}

check npm run format:check
check npm run typecheck
check npm run lint
check npm run rust:fmt
check "${clippy[@]}" "${app[@]}" --bins --lib -- -D warnings
# Release Clippy embeds dist/, so the frontend build comes first.
check npm run build
check "${clippy[@]}" "${app[@]}" --release --features tauri/custom-protocol --bins --lib -- -D warnings
check npm run notices

if ((${#failed[@]})); then
    printf '\nFailed checks:\n'
    printf '  %s\n' "${failed[@]}"
    exit 1
fi
printf '\nAll checks passed.\n'
