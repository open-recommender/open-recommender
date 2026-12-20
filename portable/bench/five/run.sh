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
cd "$dir"
python "$src/report.py" prepare
target/release/bench >Rust.txt
python "$src/bench.py" >Python.txt
node "$src/bench.mjs" >Node.txt
./go-bench >Go.txt
java --enable-native-access=ALL-UNNAMED "-Dopenrecommender.backend=${JAVA_BACKEND:-wasm}" -Xms128m -Xmx1g -cp "$java/classes:$(cat "$java/classpath")" "$src/Bench.java" >Java.txt
python "$src/report.py" report
