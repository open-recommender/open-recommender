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

Use the MovieLens 1M fixture and Maven build above with JDK 22+, cgo and a native library for the build host. From the repository root with the workspace dependencies installed, activate a Python 3.12 virtual environment and run:

```sh
pnpm build:engine
pnpm build:core
python -m pip install ./python
bash portable/bench/five/run.sh
```

The runner writes temporary inputs, local builds and output under the fixture directory. Use a fresh fixture directory. [Paired results](five/paired.ndjson) contain two JSON objects, one per launch order, with five rows per backend in each. Go and Java use Wasm in the unsuffixed columns. The Native suffix selects cgo or FFM. Each row is p50, p95, p99 and total timed duration in nanoseconds for 300 sequential calls. Use the nearest rank within each round and the median of each column across rounds. Each order starts a fresh process per backend with one full warmup round. Pool all ten rounds per backend for the table. The timer covers the public scored API, including binding conversions. Input preparation, printing, model loading and reference checks are outside the timer. The report checks all ordered IDs and float32 scores including warmups. Run Python with assertions enabled.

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

### Java binary requests and model replacement

The preceding native measurements used JSON. On the same M4 Pro with JDK 23 we compared commit `829de26` (base) with the binary Java adapter (current). Both call the same Rust PCTM implementation. Fit and snapshot formats are unchanged. The comparison includes Java input encoding, FFM, ranking and output decoding. It excludes HTTP.

Four fresh JVMs per version ran in alternating order (JSON first in pairs one and three, binary first in pairs two and four). Each warmed up on 300 MovieLens 1M queries then replayed five rounds of 300. Ordered IDs and float score bits matched the reference for all calls. [Round data](five/java-comparison.json) gives p50, p95, p99 and total nanoseconds per round. The summary uses the median of each column.

| Adapter |      p50 |       p95 |       p99 |
| ------- | -------: | --------: | --------: |
| JSON    | 35.04 µs | 171.29 µs | 186.31 µs |
| Binary  | 22.71 µs | 141.54 µs | 147.65 µs |

[Reload](five/Reload.java) counts completed recommendations from one busy reader during each of 20 snapshot loads after one warmup. Median reads increased from [2](five/reload-base.csv) to [2,862.5](five/reload-current.csv). The measurement includes the edges of the load window. Median load time increased from 17.93 to 19.62 ms. Readers keep using the previous model during preparation. The swap still waits for active readers and needs memory for both models.

[Soak](five/Soak.java) ran four readers at a combined target of 2,000 calls/s for 15 minutes with 90 reloads. All 1,800,000 results matched the initial model. Across [90 ten-second windows](five/soak.csv), median window p99 was 1.154 ms. Window p99 rose from 0.293 to 1.184 ms. The slowest call took 69.175 ms. Measured from scheduled start, 323 calls finished over 10 ms late. Other work ran on the machine during part of the test. The cause of the slowdown remains unknown.

Sampled RSS grew from 346 to 375 MiB. Used Java heap ranged from 44 to 116 MiB. JVM counters ended at 99 collections and 113 ms of GC time. These periodic samples cannot rule out leaks or capture every peak. The fixed arrival rate does not measure maximum throughput.

To replay on macOS with JDK 23, first run `bash portable/bench/five/run.sh` from the repository root to prepare the fixture. For the baseline, build the previous JAR separately and put it first on the classpath.

```sh
cd .tools/portable/fixture
j=../../../portable/java/target
bench=../../../portable/bench/five
cp="$j/open-recommender-1.0.0.jar:$(cat "$j/classpath")"
run_java() {
  java --enable-native-access=ALL-UNNAMED -Dopenrecommender.backend=native \
    -Xms128m "-Xmx$1" -cp "$cp" "$bench/$2.java" "${@:3}"
}
run_java 1g Bench
run_java 1g Reload
run_java 512m Soak 90
```

### Java pacing and memory

Repeat the Java commands above with `run_java 512m Soak 90 alternate` and `run_java 512m Pacing`. Use a fresh process for each. No model or thread settings are changed inside either run.

- [Alternating load](five/control.csv) used four readers and five ten-second windows per phase, starting with no reloads. All 1.8 million recommendations matched. Median window p99 was 1.109 ms without reloads and 1.120 ms with reloads. Both reached 1.181 ms. An independent arithmetic probe also varied. The machine was shared with build and test work. A live memory inspection coincided with window 32, which recorded 2,392 of 2,475 late completions. Keep that disturbance in mind when interpreting the raw observations.
- [Pacing](five/pacing.csv) used one reader without replacements. After 3,000 warmups it alternated paired orders for 16 rounds of 3,000 requests each. Median round p99 was 0.193 ms back to back and 1.106 ms at a 2 ms interval. Thread CPU p99 also rose, from 0.195 to 1.108 ms. Timing excludes the intentional sleep. This reproduces a reversible latency shift without model swaps. It does not identify a specific CPU state or explain the earlier 69 ms outlier.
- Sampled RSS started at 301 MiB, peaked at 360 MiB and ended at 264 MiB. GC counters ended at 102 collections and 119 ms. A live macOS `leaks` scan reported 37,456 bytes in 814 allocations with restricted JVM visibility. Attribution remains uncertain. A separate [native lifetime probe](five/lifetime.c) reported zero leaked bytes after 10,000 cycles with both recommendation formats and a failure path. This does not cover the Java runtime. The Go process scan reported 48 bytes in the Go runtime's XPC initialization.

On macOS, after building the native library, run:

```sh
cc portable/bench/five/lifetime.c -Lportable/wasm/target/release -lopen_recommender_portable -o .tools/lifetime
leaks --atExit -- .tools/lifetime
```

### MovieLens 25M

Use [MovieLens 25M](https://grouplens.org/datasets/movielens/25m/) locally. The archive MD5 was `6b51fb2759a8657d3bfcbfc42b592ada`. Extract ratings.csv and run three times on macOS after building:

```sh
cargo build --release --locked --manifest-path portable/wasm/Cargo.toml --example reference
/usr/bin/time -l portable/wasm/target/release/examples/reference ml-25m/ratings.csv .tools/large
/usr/bin/time -l portable/wasm/target/release/examples/reference restore .tools/large
```

[Three snapshot runs](five/snapshot.csv) used all 25,000,095 ratings grouped by 162,541 users, sorted by timestamp with file order for ties. Fit uses the existing ml1m profile and excludes parsing. Peak RSS covers the entire process including CSV input and the snapshot attempt. For each length the benchmark samples 1,100 evenly spaced eligible users in user ID order, uses the last items of each history, excludes IDs 1 and 2, and measures 1,000 top-ten calls after 100 warmups. This measures in-memory work only. The [previous run](five/large.csv) hit the old 64 MiB byte API cap. File streaming already supported 512 MiB. The benchmark does not measure held-out recommendation quality.

The model is 447,152,548 bytes (426.44 MiB), SHA-256 `735f932d8dc6d2da1f7a4964aa7380b9c44499c8bd240fa404dc637669cbf068`. The original streaming writer produced identical bytes. Use an empty private output directory. The local validation fixture contains histories and reference answers.

| Operation                           | Median of three runs |
| ----------------------------------- | -------------------: |
| Fit                                 |             4,251 ms |
| Buffered file write, flush and sync |               752 ms |
| File restore in a new process       |               267 ms |
| Encode to bytes                     |               584 ms |
| Decode from bytes                   |               244 ms |

The OS cache was not flushed. File restore includes opening and validating the snapshot. It excludes reading the test queries. Peak process RSS was 3.31 GiB for the training process including input and byte tests, and 522 MiB for the file restore process including validation. Every run checked all ten ordered IDs and float32 score bits for 3,300 queries against the trained model for both restore methods.

With the same restore harness and alternating launch order, the previous reader (695bafb) took 308, 313, 311 and 314 ms. Reserving the validated row length took 288, 286, 289 and 291 ms. Median peak RSS fell from 571 to 522 MiB. This separate comparison ran alongside other tests.

We also loaded the same bytes in each binding, saved a byte-identical copy and compared the same 3,300 rankings per backend. Single-process peak RSS during this check was 1.35 GiB for Python, 1.74 GiB for Node, 1.75 GiB for native Go, 3.05 GiB for Go Wasm, 1.89 GiB for Java FFM and 2.38 GiB for Java Wasm. Java ran with a 6 GiB heap ceiling. These observations include host buffers and runtime overhead. They are not minimum memory requirements. Prefer native execution for large snapshots.

### Native snapshots over 512 MiB

For a capacity test, append one copy of every MovieLens 25M history as a separate user with every item prefixed by `copy-`. The 50,000,190 events are synthetic expansion, not additional observations. Training uses the same profile and scoring. Use the build above and an unused directory per run.

```sh
bin=portable/wasm/target/release/examples/reference
for run in 1 2 3; do
  dir=".tools/double-$run"
  /usr/bin/time -l "$bin" ml-25m/ratings.csv "$dir" double
  /usr/bin/time -l "$bin" restore "$dir"
done
```

[Three runs](five/native-snapshot.csv) produced an 894,600,289-byte v1 snapshot. File save including flush and sync took 1,665 ms and fresh-process restore took 574 ms (medians, Apple M4 Pro). The OS cache may have been warm. Restore peak RSS including query validation was 1.00 GiB. Median p95 for a 200-item history was 1.698 ms after training and 1.398 ms after file restore. Each run checked all 3,300 top-ten rankings and float32 score bits for byte and file restore.

[Six paired runs](five/mapping.csv) alternated which reader went first. Each used a fresh process and the same immutable file. The mmap prototype opened a read-only mapping with memmap2 0.9.12, called `Pctm::deserialize` on the mapped slice, then dropped the mapping. The streaming reader used `Pctm::load`. Timers included opening, validation and decoding but excluded checking the 3,300 results. Median elapsed times were 592.5 ms for mmap and 589.0 ms for streaming. Median peak RSS including validation was 1.83 GiB and 1.00 GiB respectively. RSS includes file-backed pages. Neither path performs lazy ranking from disk. Streaming remains the default.

We separately restored, re-saved and queried this file in native Python, Go and Java, once via file methods and once via byte arrays. All six output files matched byte for byte and each process matched all 3,300 responses. The Java file test used a 128 MiB heap with additional native memory outside the heap. Wasm retains its 512 MiB snapshot limit.
