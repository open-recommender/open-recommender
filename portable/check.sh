#!/bin/sh
set -eu
cd "$(dirname "$0")"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
node --input-type=module -e '
  import assert from "node:assert/strict"
  import { readFileSync } from "node:fs"
  const module = new WebAssembly.Module(readFileSync("go/pctm.wasm"))
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const engine = new WebAssembly.Instance(module).exports
  assert.equal(engine.abi_version(), 1)
  assert.equal(engine.snapshot_buffer((512 << 20) + 1), 0)
  assert.equal(engine.input_buffer((64 << 20) + 1), 0)
'
(
  cd go
  PCTM_TEST_SNAPSHOT="$scratch/node.pctm" go test -race -count=1 ./...
  go vet ./...
  cargo build --release --locked --manifest-path ../wasm/Cargo.toml
  lib="$PWD/../wasm/target/release"
  export CGO_LDFLAGS="-L$lib"
  export LD_LIBRARY_PATH="$lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  cc -Wall -Wextra -Werror ../bench/five/lifetime.c -L"$lib" -lopen_recommender_portable -o "$scratch/lifetime"
  "$scratch/lifetime"
  go vet -tags pctm_native ./...
  go test -race -tags pctm_native -count=1 ./...
)
mvn -B -f java/pom.xml package dependency:build-classpath -Dmdep.outputFile=target/classpath
java -cp "java/target/test-classes:java/target/open-recommender-1.0.0.jar:$(cat java/target/classpath)" \
  io.github.openrecommender.ContractCheck "$scratch/java.pctm"
cargo run --locked --manifest-path ../Cargo.toml -p recommender-engine --example snapshot -- "$scratch"
cmp "$scratch/java.pctm" "$scratch/rust.pctm"
unzip -p java/target/open-recommender-1.0.0.jar pctm.wasm >"$scratch/pctm.wasm"
cmp go/pctm.wasm "$scratch/pctm.wasm"
