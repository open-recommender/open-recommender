#!/bin/sh
set -eu
cd "$(dirname "$0")"
case "$(uname -s)" in
  Darwin) os=macos; ext=dylib ;;
  Linux) os=linux; ext=so ;;
  *) exit 0 ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch=aarch64 ;;
  x86_64) arch=x86_64 ;;
  *) exit 0 ;;
esac
if ! command -v cargo >/dev/null; then
  echo "No cargo, building the Wasm-only JAR"
  exit 0
fi
export CARGO_TARGET_DIR="$PWD/target/rust"
cargo build --release --locked --manifest-path ../wasm/Cargo.toml
dest=target/classes/native/$os-$arch
mkdir -p "$dest"
cp "$CARGO_TARGET_DIR/release/libopen_recommender_portable.$ext" "$dest/"
"$1/bin/javac" --release 22 -proc:none -cp target/classes -d target/classes src/main/java22/io/github/openrecommender/NativeBackend.java
