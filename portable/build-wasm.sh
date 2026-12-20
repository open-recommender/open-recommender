#!/bin/sh
set -eu
cd "$(dirname "$0")"
export CARGO_TARGET_DIR="$PWD/wasm/target"
root=$(cd .. && pwd)
cargo_home=${CARGO_HOME:-"$HOME/.cargo"}
export CARGO_ENCODED_RUSTFLAGS
CARGO_ENCODED_RUSTFLAGS=$(printf '%s\037%s\037%s\037%s' \
  "--remap-path-prefix=$root=/open-recommender" \
  "--remap-path-prefix=$cargo_home=/cargo" \
  '-Clink-arg=--max-memory=1879048192' '-Clink-arg=--strip-all')
cargo build --locked --manifest-path wasm/Cargo.toml --target wasm32-unknown-unknown --release
wasm="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/open_recommender_portable.wasm"

install -m 644 "$wasm" go/pctm.wasm
