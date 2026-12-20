#!/usr/bin/env bash
set -euo pipefail
src=$PWD/portable/bench/five
dir=$PWD/.tools/portable/fixture
java=$PWD/portable/java/target
cp "$src/main.rs" "$dir"
cat >"$dir/Cargo.toml" <<TOML
[package]
name = "embedded-bench"
version = "0.1.0"
edition = "2024"
[[bin]]
name = "bench"
path = "main.rs"
[dependencies]
recommender-engine = { path = "$PWD/engine", default-features = false }
[workspace]
TOML
cargo build --release --manifest-path "$dir/Cargo.toml"
(cd portable/go && go build -o "$dir/go-bench" "$src/main.go")
cargo build --release --locked --manifest-path portable/wasm/Cargo.toml
lib="$PWD/portable/wasm/target/release"
(cd portable/go && CGO_LDFLAGS="-L$lib" go build -tags pctm_native -o "$dir/go-native" "$src/main.go")
export LD_LIBRARY_PATH="$lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
cd "$dir"
python "$src/report.py" prepare
classpath="$java/open-recommender-1.0.0.jar:$(cat "$java/classpath")"
bench_java() {
  java --enable-native-access=ALL-UNNAMED "-Dopenrecommender.backend=$1" -Xms128m -Xmx1g -cp "$classpath" "$src/Bench.java"
}
for order in forward reverse; do
  if [[ $order == forward ]]; then
    target/release/bench >Rust.txt
    python "$src/bench.py" >Python.txt
    node "$src/bench.mjs" >Node.txt
    ./go-bench >Go.txt
    ./go-native >GoNative.txt
    bench_java wasm >Java.txt
    bench_java native >JavaNative.txt
  else
    bench_java native >JavaNative.txt
    bench_java wasm >Java.txt
    ./go-native >GoNative.txt
    ./go-bench >Go.txt
    node "$src/bench.mjs" >Node.txt
    python "$src/bench.py" >Python.txt
    target/release/bench >Rust.txt
  fi
  python "$src/report.py" report GoNative JavaNative
done
