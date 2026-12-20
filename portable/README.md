# Embed OpenRecommender in Go or Java

Go and Java both ship the same [PCTM WASM module](go/pctm.wasm). The engine runs inside your app process. Your app supplies the current history and exclusions. Keep event storage and training schedules in your app.

Use the library with an existing HTTP route or call it from a background job. The examples each run a single app with a home route and a recommendation route. Start with one loaded model per process. Calls into one WASM instance are serialized because they share linear memory. Additional instances hold additional model copies, so measure that memory cost before adding them.

## Go

The module uses Go 1.25 or later and wazero. When developing against a checkout, use a local module replacement or start with the example.

```sh
cd portable/go
go run ./cmd/recommend
```

[Example app](go/cmd/recommend/main.go) · [Go API](go/engine.go)

From an existing handler, call `engine.Recommend(ctx, history)` on the engine that your app created with `recommender.New(ctx)` and loaded at startup. Call `Close` during shutdown.

At startup, call `engine.Fit(ctx, histories)` or restore with `engine.LoadFile(ctx, path)`. The default profile is `ml1m`. Choose another with `engine.FitWithProfile(ctx, histories, "beauty")`.

The default returns up to ten unseen items with IDs and scores. Use `engine.RecommendTop(ctx, history, 3)` for three items or `engine.RecommendTop(ctx, history, 3, soldOut...)` to exclude unavailable IDs too.

### Native Go option

The default build embeds Wasm and needs no Rust compiler. For a source checkout on Linux or macOS, use cgo to link the same native Rust library as Java. Run from the repository root with a C compiler and Rust 1.100.1 installed.

```sh
cargo build --locked --release --manifest-path portable/wasm/Cargo.toml
lib="$PWD/portable/wasm/target/release"
cd portable/go
CGO_ENABLED=1 CGO_LDFLAGS="-L$lib" go build -tags pctm_native -o recommend ./cmd/recommend
LD_LIBRARY_PATH="$lib" ./recommend
```

Keep the matching shared library available at runtime. Linux uses the loader path shown above. On macOS the linker records the library install name. Verify it with `otool -L recommend` before moving the executable. The Go module alone contains no native binary. The build tag selects the backend for the entire program. Both serialize calls per engine and support the same API. Always close native engines to release the model.

## Java

The temporary CI bundle contains one JAR with native libraries for Linux and macOS on x86-64 and ARM64, Windows on x86-64, and the shared Wasm fallback. JDK 22+ can use the native library on matching hosts without installing Rust. JDK 17+ can run Wasm. Download a successful main build with a signed-in GitHub CLI. Run in Bash or Zsh with Maven and shasum. Artifacts expire after 30 days. This installs into your local Maven cache.

```sh
(
  set -e
  repo=open-recommender/open-recommender
  run=$(gh run list -R "$repo" -w portable.yml -b main --event push --status success --limit 1 --json databaseId -q '.[0].databaseId')
  test -n "$run"
  cd "$(mktemp -d)"
  gh run download "$run" -R "$repo" -n java-preview
  shasum -a 256 -c SHA256SUMS
  mvn org.apache.maven.plugins:maven-install-plugin:3.1.4:install-file -Dfile=open-recommender-1.0.0.jar -DpomFile=pom.xml
)
```

To build locally, use JDK 17+ and Maven. Maven running on JDK 22+ with Rust 1.100.1 on Linux or macOS (arm64 or x86-64) bundles a native library for the build host with the Wasm fallback. Use a clean build when changing platforms or profiles. To skip Rust run `mvn clean install -DwasmOnly`.

On JDK 22+ with a matching library and native access, an engine supports concurrent reads. Fit and load prepare a separate engine while requests continue reading the current model. Publication waits for active readers and briefly locks the swap. Failed preparation leaves the current model in place. Allow enough memory for both models plus training buffers. Close the engine at shutdown. The JVM must be able to load native code from a private temporary directory. Native models use memory outside the Java heap. Grant native access only to trusted code on the classpath.

Check `engine.isNative()`. Default `auto` falls back to Wasm at startup if native execution is unavailable. Set `-Dopenrecommender.backend=native` to require native execution or `-Dopenrecommender.backend=wasm` to force Wasm. JDK 17–21 use Wasm in auto mode.

```sh
cd portable/java
mvn clean install dependency:build-classpath -Dmdep.outputFile=target/classpath
java --enable-native-access=ALL-UNNAMED -cp "target/test-classes:target/open-recommender-1.0.0.jar:$(cat target/classpath)" \
  io.github.openrecommender.ExampleApp
```

[Example app](java/src/test/java/io/github/openrecommender/ExampleApp.java) · [Java API](java/src/main/java/io/github/openrecommender/Engine.java)

Use local Maven coordinates `io.github.open-recommender:open-recommender:1.0.0` from a Maven or Gradle consumer after installation. In a Spring or other JVM app, share an `Engine` initialized at startup and call `engine.recommend(history)` inside the controller.

At startup, call `engine.fit(histories)` or restore with `engine.load(snapshot)`. The default profile is `ml1m`. Choose another with `engine.fit(histories, "beauty")`.

The default returns up to ten unseen items with IDs and scores. Use `engine.recommend(history, 3)` for three items or `engine.recommend(history, 3, soldOut)` to exclude unavailable IDs too.

## Get a first recommendation

The examples fit a tiny fixture when no model file is supplied. Start one example and run this request against that app.

```sh
curl -fsS http://127.0.0.1:8080/recommend \
  -H 'Content-Type: application/json' \
  -d '{"history":["A"]}'
```

The ordered IDs are C and B. For your own model, fit on oldest-first histories, save the v1 snapshot and start the app with `PCTM_MODEL` pointing at that file. Viewers' histories stay in your own database. Use trusted snapshots. Use `LoadFile` and `SaveFile` in Go or `loadFile` and `saveFile` in Java. Native calls stream directly to a new file or from a trusted local path. Wasm buffers snapshots up to 512 MiB. Native byte arrays remain subject to host allocation and array limits. Other calls retain the 64 MiB limit. Each Wasm guest can grow to 1,792 MiB of linear memory. Prefer native execution for large models. Plan memory headroom for both the loaded model and training or snapshot operations. For large workloads, train separately and load the snapshot at startup.

## Build and verify

Run `sh portable/build-wasm.sh` from the repository root with the pinned Rust version and `wasm32-unknown-unknown` target. The script writes one shared module to `portable/go/pctm.wasm`. Go embeds it and Maven packages the same file. Run `sh portable/check.sh` with Go, Maven, Node, Rust and Java on PATH. The checks exercise validation and concurrent calls and compare snapshots with native Rust.

See [the ABI](wasm/ABI.md) and [the measured workload](bench/README.md).
