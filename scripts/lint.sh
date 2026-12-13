#!/usr/bin/env bash
set -euo pipefail

git ls-files -z --cached --others --exclude-standard -- '*.sh' ':!.agents/**' | xargs -0 -r shellcheck

lint_rust() {
  local manifest=$1
  cargo fmt --manifest-path "$manifest" --all --check
  cargo clippy --manifest-path "$manifest" --locked --workspace --all-targets --all-features -- \
    -D warnings -D clippy::pedantic -D clippy::undocumented_unsafe_blocks \
    -D clippy::dbg_macro -D clippy::todo -D clippy::unimplemented \
    -D clippy::unwrap_used -D clippy::expect_used -D clippy::panic \
    -D clippy::unnecessary_safety_comment -D clippy::unnecessary_safety_doc \
    -D clippy::mem_forget -D clippy::exit -D unsafe_op_in_unsafe_fn
  cargo deny --manifest-path "$manifest" --workspace --all-features --locked check advisories bans sources
}

if [[ -f Cargo.toml ]]; then
  lint_rust Cargo.toml
  lint_rust python/Cargo.toml
else
  git ls-files -z --cached --others --exclude-standard -- '*/Cargo.toml' ':!.agents/**' |
    while IFS= read -r -d '' manifest; do
      lint_rust "$manifest"
    done
fi
