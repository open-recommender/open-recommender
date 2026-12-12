#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cargo build --locked --release --lib --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir engine/dist --out-name engine \
  "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/recommender_engine.wasm"
