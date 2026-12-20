# Go and Java embedded recommendations

Apple M4 Pro, macOS ARM64, 24 GB RAM. Node 26.15.0 drove loopback HTTP. The two apps ran one at a time. Go 1.27.5 used wazero 1.12.0. OpenJDK 23 used Chicory 1.7.5 with runtime compilation and a 1 GiB heap ceiling.

The model used all 1,000,209 [MovieLens 1M](https://grouplens.org/datasets/movielens/1m/) ratings as ordered item IDs, with no rating values. A native Rust build fitted the model and wrote the 29 MiB v1 snapshot. For each history length (1, 20, 200), sample 100 users with enough history. Each query asks for 10 items and applies two explicit exclusions. Check the ordered IDs and the exact binary32 scores after JSON decoding.

| Runtime | Concurrent requests | Requests/s | p95 (ms) | p99 (ms) | Process RSS (MiB) |
| ------- | ------------------: | ---------: | -------: | -------: | ----------------: |
| Go      |                   1 |       3505 |     0.59 |     0.61 |               241 |
| Go      |                   8 |       5004 |     2.29 |     2.58 |               241 |
| Go      |                  32 |       5061 |     6.96 |     7.06 |               241 |
| Java    |                   1 |        899 |     2.88 |     2.97 |               340 |
| Java    |                   8 |       1033 |    14.59 |    17.30 |               340 |
| Java    |                  32 |       1028 |    58.51 |    62.09 |               340 |

Startup through socket readiness took 0.53 s for Go and 4.53 s for Java. These are single observations and include snapshot loading. The first request took 3.56 ms and 77.14 ms respectively. After startup, each app answered 300 reference requests and three rounds of 300 requests per concurrency level. The table gives medians of the three rounds. The timer includes HTTP and response parsing. Process RSS is sampled after each run. A single model instance serializes inference. The numbers describe the full examples, including their HTTP servers and runtime choices.

The [Java interpreter run](java-interpreter.ndjson) is an exploratory comparison. At 32 concurrent requests it handled roughly 29 requests/s. The compiled mode was selected for the Java implementation. See the [Go samples](go.ndjson) and [Java samples](java.ndjson) for final runs.

## Reproduce

Use the repository root. Rebuild the common WASM or use the checked-in bytes. Fetch the dataset from GroupLens and build the fixture with native Rust.

```sh
mkdir -p .tools/portable
curl -fsSL https://files.grouplens.org/datasets/movielens/ml-1m.zip -o .tools/portable/ml-1m.zip
unzip -p .tools/portable/ml-1m.zip ml-1m/ratings.dat > .tools/portable/ratings.dat
cargo run --locked --release --manifest-path portable/wasm/Cargo.toml --example reference -- \
  .tools/portable/ratings.dat .tools/portable/fixture
(cd portable/go && go build -o ../../.tools/portable/go-app ./cmd/recommend)
mvn -f portable/java/pom.xml package dependency:build-classpath -Dmdep.outputFile=target/classpath
node portable/bench/http.ts .tools/portable/fixture .tools/portable/go-app
java_dir=portable/java/target
node portable/bench/http.ts .tools/portable/fixture java -Dopenrecommender.backend=wasm -Xms128m -Xmx1g \
  -cp "$java_dir/test-classes:$java_dir/open-recommender-1.0.0.jar:$(cat "$java_dir/classpath")" \
  io.github.openrecommender.ExampleApp
```

The ratings archive SHA-256 was `a6898adb50b9ca05aa231689da44c217cb524e7ebd39d264c56e2832f2c54e20`. The native snapshot SHA-256 was `e288214c189673fc6df028da44221e3a8d11affe015be80fc03387e151fcad3f`.

## Five embedded runtimes

Use the MovieLens 1M fixture and Maven build above. From the repository root with the workspace dependencies installed, activate a Python 3.12 virtual environment and run:

```sh
pnpm build:engine
pnpm build:core
python -m pip install ./python
bash portable/bench/five/run.sh
```

The runner writes temporary inputs, local builds and output under the fixture directory. Use a fresh fixture directory. [Results](five/results.json) contain five rows per client. Each row is p50, p95, p99 and total timed duration in nanoseconds for 300 sequential calls. Use the nearest rank within each round and the median of each column across rounds. One process per language runs one full warmup round before measurement. The timer covers the public scored API, including binding conversions. Input preparation, printing, model loading and reference checks are outside the timer. The report checks all ordered IDs and float32 scores including warmups. Run Python with assertions enabled.

Apple M4 Pro, macOS ARM64, Rust 1.100.1 release, CPython 3.12.16, Node.js 26.15.0, Go 1.27.5 and OpenJDK 23.0.2. The model SHA-256 was `e288214c189673fc6df028da44221e3a8d11affe015be80fc03387e151fcad3f` and cases SHA-256 was `c7c16c84f3251670ee4a7dc0772f90744d81be9575d1a23afa865ae94a39ef60`.

### Java memory comparison

Java uses Chicory's compiled runtime with ByteArrayMemory. To reproduce the baseline on the same checkout, remove the memory factory override and its import, rebuild with Maven and repeat the five-runtime procedure. The default is ByteBufferMemory in Chicory 1.7.5. Compare the median p95 across five rounds. Each variant matched all ordered IDs and binary32 scores.

| JDK      | Default (ms) | ByteArrayMemory (ms) |
| -------- | -----------: | -------------------: |
| 23.0.2   |        3.414 |                2.754 |
| 27.0.1.1 |        3.381 |                2.756 |

These A/B runs used compiled harness classes. The separate Java refresh in the five-runtime table used the packaged JAR and source-file launcher on JDK 23, with the same fixture and heap settings. [Previous Java measurements](https://github.com/open-recommender/open-recommender/blob/86027b8/portable/bench/five/results.json) used the default memory implementation. The other four runtime rows are unchanged.

### Java native execution

Build on JDK 22+ with Rust as described in the [Java guide](../README.md#java). Run `JAVA_BACKEND=native bash portable/bench/five/run.sh`. For HTTP replace `-Dopenrecommender.backend=wasm` with `--enable-native-access=ALL-UNNAMED -Dopenrecommender.backend=native`. Both benchmarks fail on startup if the requested backend is unavailable.

On the same M4 Pro and JDK 23, median p95 was 0.168 ms for native calls and 2.749 ms in the earlier Wasm run. The [native rows](five/java-native.json) follow the same nanosecond schema. The [native HTTP run](java-native.ndjson) reached 25,423 requests/s with eight requests in flight and a p95 of 0.610 ms. Each round contains only 300 requests. The Wasm example serializes access to one instance. Native execution permits parallel readers on one model.
