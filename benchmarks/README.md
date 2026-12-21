# Predicting the next watch

## Selecting offline baselines

Build with `pnpm build:engine` and run `node benchmarks/offline.ts`. Copy the script to a checkout of `88608e0` to measure the previous implementation. Each case has 10,000 synthetic users and 100,000 events. The timed step groups and sorts histories, builds daily, weekly and last-item baselines and selects one on a validation split. It excludes file input, PCTM training, paired resampling and HTTP.

Medians in milliseconds on an Apple M4 Pro with Node 26.15.0, three warmups and 11 timed runs. Both revisions returned identical selection reports for all three cases.

|  Items | Previous | Current |
| -----: | -------: | ------: |
|    100 |   38.103 |  28.528 |
|  1,000 |   43.012 |  32.396 |
| 10,000 |   75.640 |  52.605 |

These timings include both the TypeScript changes and batched Rust tie keys. The Wasm module grew from 526,446 to 529,749 bytes.

## Serving signed rows

Build the engine with `pnpm build:engine` and run `node benchmarks/serving.ts`. Copy the same script into a checkout of `3522d56` for the baseline. All four result digests matched on an Apple M4 Pro with Node 26.15.0.

Each timed request starts with a fresh catalogue string. Timing covers catalogue lookup, signature checks on misses, model preparation when needed, ranking and result checks. It excludes HTTP, database I/O and string creation. The row strings are reused. Times are medians in milliseconds.

|   Items | Strides | Previous miss |   Miss | Previous repeat | Repeat |
| ------: | ------: | ------------: | -----: | --------------: | -----: |
|   1,000 |       1 |         0.147 |  0.114 |           0.010 |  0.010 |
|   1,000 |      37 |         0.695 |  0.488 |           0.010 |  0.010 |
|  10,000 |      37 |         0.750 |  0.526 |           0.027 |  0.027 |
| 180,000 |       — |        85.532 | 80.719 |          82.333 |  0.569 |

The first three cases use 20 history items and the stride patterns below. They clear only the rows before each pair of requests and measure 101 pairs after three warmups. The last case isolates catalogue reuse with one history item and no outgoing edges. It clears the whole cache before each pair and measures 11 pairs after three warmups. The 2,228,891-byte catalogue previously exceeded the cache limit.

Catalogue and row payloads share 6 MiB per open store, with at most 4 MiB each. Catalogues above 200,000 items or 4 MiB use stateless ranking. Decoded indexes, runtime allocations and temporary buffers consume additional memory.

## Training and preparing database rows

Run `pnpm build:engine` and `node benchmarks/storage.ts`. For the baseline, copy the script into a checkout of `fedf09c` and run the same commands there. Compare the SHA-256 of the catalogue and ordered source IDs and row payloads for each case before comparing timings.

Each synthetic viewer contributes 20 events. The stride determines the distance between consecutive item IDs, wrapping at the catalogue size. With 37 strides, viewers take different paths through the same catalogue. The timer covers grouping, ML-1M training, validation and producing JSON rows for storage. It excludes database access, signing, HTTP and recommendation requests.

Apple M4 Pro, Node 26.15.0, three warmups and 21 timed fits per case. Times are milliseconds. All six output hashes matched.

|  Items | Strides | Previous median |  Median | Previous p95 |     p95 |
| -----: | ------: | --------------: | ------: | -----------: | ------: |
|    100 |       1 |           0.709 |   0.425 |        0.933 |   0.721 |
|    100 |      37 |           1.693 |   0.780 |        1.973 |   0.906 |
|  1,000 |       1 |           6.222 |   3.705 |        6.707 |   4.032 |
|  1,000 |      37 |          29.527 |  12.071 |       33.814 |  12.504 |
| 10,000 |       1 |          65.692 |  38.988 |       72.205 |  41.149 |
| 10,000 |      37 |         314.045 | 128.654 |      346.025 | 131.281 |

The Wasm module grew from 495,606 to 520,490 bytes. It now writes rows directly with JavaScript-compatible number formatting.

## HTTP response time

Run `pnpm build:engine` and `node benchmarks/http.ts` from the repository root. To reproduce the baseline, copy the same script to a checkout of `b7cfa5d` and build its own engine. Run each version three times in alternating order. Compare the median of each metric across runs. The [recorded measurements](http.json) include the Wasm digest and the digest of all ordered top-ten lists in user request order. Check that all six result digests match.

Each run seeds a temporary SQLite file in a separate process. User i chooses 20 consecutive IDs beginning at 10i, wrapping at 10,000. This creates 20,000 interactions for 1,000 users with overlapping histories. A separate client sends 100 sequential warmups and then 1,000 requests across four concurrent lanes on loopback. Timing includes HTTP, authentication, database transactions, ranking and JSON decoding. Peak server RSS includes startup and warmup, excluding the client and training. The synthetic sequences have few distinct transitions per item. Remote databases, dense histories and cold starts can change the result.

### Repeated recommendations

Run `BENCH_REQUESTS=5000 node benchmarks/http.ts` on `1b2dcb3` and this revision, alternating builds for five runs each. In the [raw measurements](resident.json), all ten runs completed without errors and produced the same ordered result digest. Medians on one Apple M4 Pro with Node 26.15.0 follow.

| SQLite on loopback      |      p50 |      p95 |      p99 | Requests/s | Peak server RSS |
| ----------------------- | -------: | -------: | -------: | ---------: | --------------: |
| Catalog only            | 1.190 ms | 1.660 ms | 2.178 ms |      3,142 |       203.3 MiB |
| Catalog and signed rows | 0.745 ms | 1.357 ms | 1.934 ms |      4,651 |       219.8 MiB |

The same users return five times. The server still reads the current rows from SQLite on every request. Reusing verified rows saves signature checks, parsing and transfer to Wasm at the cost of memory. A workload with little overlap may see less benefit. These measurements do not estimate network latency or recommendation quality.

## Scaling by event count

The [six runs](events.json) use Apple M4 Pro, macOS arm64, Rust 1.100.1 and release builds. Each synthetic user makes 50 independent selections among 50,000 items with seed 42. Alternate the two sizes three times after building. Report per-column medians. The process peak includes input generation, fitting and querying. The fit timer excludes generation. Timed top-ten queries follow 100 warmups and use 1,000 histories per length. Digests include warmups and cover IDs and binary32 scores.

```sh
cargo build --locked --release --example scale
for run in 1 2 3; do
  /usr/bin/time -l target/release/examples/scale 1000000
  /usr/bin/time -l target/release/examples/scale 10000000
done
```

The macOS time command reports peak RSS in bytes. These synthetic workloads measure in-process capacity, not HTTP throughput or accuracy. Repeated transitions, catalog size and platform can change memory demand.

## Large embedded models

The [large-model measurements](large.json) use the current core and the `--worker` path in `scale.ts`. Each ten-item history is duplicated for one quarter of groups. This creates a sparse model and does not represent the HTTP server or dense real-world histories. Each history length has 20 warmups and 100 timed requests. Fit timing includes the in-process model build. RSS includes the Node process and model.

```sh
node benchmarks/scale.ts --worker core 100000
node benchmarks/scale.ts --worker core 1000000
```

## Concurrent requests and short soak

The HTTP benchmark accepts `BENCH_CONCURRENCY` and `BENCH_REQUESTS`. Each lane sends its next request only after the previous one completes. The server records its resident set size every second. Run each test from the repository root after building the engine.

```sh
BENCH_CONCURRENCY=10 node benchmarks/http.ts
BENCH_CONCURRENCY=100 node benchmarks/http.ts
BENCH_CONCURRENCY=1000 node benchmarks/http.ts
BENCH_CONCURRENCY=10 BENCH_REQUESTS=100000 node benchmarks/http.ts
BENCH_CONCURRENCY=10 BENCH_REQUESTS=1000000 node benchmarks/http.ts
```

The [recorded results](concurrency.json) used synthetic data on one Mac. The client and server ran in separate local processes. The 1,000-connection burst includes failed connections, and latency percentiles cover successful responses only. The one-million-request run lasted about 13 minutes 35 seconds. It is not a long-term leak test or a capacity guarantee. The benchmark runs the HTTP app and SQLite store directly, without the server's background worker.

### New and reused connections

Run these separately on Linux with enough available file descriptors for 1,000 sockets per process.

```sh
BENCH_CONCURRENCY=1000 BENCH_CONNECTIONS=fresh node benchmarks/http.ts
BENCH_CONCURRENCY=1000 BENCH_CONNECTIONS=reuse node benchmarks/http.ts
```

Both use Node HTTP/1.1 with no application retries. The fresh run disables pooling. The reuse run first opens one keep-alive connection per lane sequentially, then sends all 1,000 requests together. Either command fails if a request fails or the measured socket reuse count differs from the selected mode. The default benchmark uses fetch and leaves pooling to the runtime.

In [one run per configuration](connections.json), Linux Docker completed both bursts. Native macOS completed the reused burst but reset 103 fresh connections. All complete runs returned the same ordered recommendations. The server requests a backlog of 2,048 pending connections. The OS can cap that queue. The exact cause of the Mac resets remains unconfirmed. For clients sending frequent requests, keep a shared connection pool and test the actual deployment.

We repeated the test three times per configuration using the same seeded SQLite dataset. The [comparison](connections.json) uses the median of three p95 values per column. The only query change was to index blocked items and use the matching SQL predicate. All 12 Linux runs returned the same ordered results.

| Linux Docker arm64, 1,000 simultaneous requests |   Before | With index |
| ----------------------------------------------- | -------: | ---------: |
| Fresh connections                               | 1,705 ms |   1,209 ms |
| Reused connections                              | 1,400 ms |     885 ms |

On native macOS with the index, fresh bursts completed 918, 905 and 949 requests. Reusing 1,000 connections completed all three runs. Limiting fresh connections to 100 at a time also completed all 3,000 requests. These are local HTTP measurements on synthetic data, including queue time.

### Shared SQLite commits

The SQLite HTTP server groups up to 16 pending recommendations at the end of an event loop turn. Each request has its own savepoint when sharing a transaction. A rejected request rolls back its own changes. A database failure that aborts the transaction fails the entire group. The server only acknowledges success after commit. Direct synchronous SQLite calls and network databases are unchanged.

Run the two connection commands above on `db46327` and the current revision. In [three paired runs](commits.json) per mode on Linux Docker arm64, all 12,000 responses had the same ordered recommendation digest per run. Median p95 dropped from 1,280 to 641 ms with fresh connections and from 920 to 480 ms with reuse. These measurements include queueing for 1,000 simultaneous requests on loopback.

## Embedded recommendation latency

The [embedded benchmark](embedded.ts) compares a resident `Recommender` with the existing JSON-based `engine.rank` on identical synthetic ML1M workloads. Each catalog has one 20-item cyclic history per item. Every item appears 20 times. Both paths train once with full rows, then rank the same histories with a limit of ten. The benchmark checks that all 3,300 ordered lists match, contain ten distinct IDs, and exclude watched IDs.

On an Apple M4 Pro, macOS ARM64, Node 26.15.0, the recorded single-process results were:

| Catalog items | Resident p50 / p95 | Existing engine p50 / p95 |
| ------------: | -----------------: | ------------------------: |
|           100 |           5 / 6 µs |              100 / 110 µs |
|         1,000 |         12 / 13 µs |              382 / 401 µs |
|        10,000 |        91 / 109 µs |          3,427 / 3,888 µs |

Each row uses 100 warmup pairs and 1,000 measured pairs, alternating which path runs first. Percentiles use the nearest-rank 500th and 950th sorted samples, rounded to microseconds. [Raw samples and machine metadata](embedded.json) are included. The timer covers each recommendation call, including JSON serialization and parsing. The existing path's per-history row selection and request construction happen before timing. Model fitting and initialization are excluded from both paths. This is a small, regular synthetic workload in one process, not an HTTP, concurrent-load, memory, or training benchmark. Results depend on hardware, runtime and data shape.

To reproduce the v0.2 timings, use commit `a97f829`. From the repository root, install dependencies and build the engine and core, then run:

```sh
pnpm build:engine
pnpm --filter @open-recommender/core build
node benchmarks/embedded.ts > /tmp/open-recommender-embedded.json
```

Use Node 26 as specified in the root package. Re-running replaces the recorded samples with measurements from the current machine.

## Node resident scaling and snapshots

[Scale results](scale.json) compare core 0.2.0 and 0.3.0 on an Apple M4 Pro with macOS arm64 and Node 26.15.0. The ML1M fixture groups consecutive IDs into disjoint 10-item training histories and repeats every fourth history once to vary popularity. Each query has a deterministic start, strides through the catalog by seven and supplies one explicit exclusion. With no history, it measures the model’s popularity correction alone. This fixture keeps transition rows sparse even at one million items.

|   Catalog | Query history | 0.2 p50 / p95 (µs) | 0.3 p50 / p95 (µs) |
| --------: | ------------: | -----------------: | -----------------: |
|     1,000 |             0 |        13.3 / 17.9 |          3.2 / 4.2 |
|     1,000 |             5 |        13.5 / 14.7 |          6.3 / 7.3 |
|     1,000 |            20 |        14.9 / 17.7 |        13.8 / 19.9 |
|     1,000 |           200 |        29.8 / 32.4 |        31.2 / 36.7 |
|    10,000 |             0 |        71.6 / 77.4 |          2.5 / 3.5 |
|    10,000 |             5 |        74.7 / 77.3 |          6.1 / 8.1 |
|    10,000 |            20 |        75.1 / 80.1 |        13.4 / 19.2 |
|    10,000 |           200 |        85.5 / 93.5 |        82.0 / 90.6 |
|   100,000 |             0 |      695.0 / 715.3 |          2.7 / 6.0 |
|   100,000 |             5 |      700.3 / 729.0 |         9.3 / 10.9 |
|   100,000 |            20 |      705.2 / 717.6 |        18.5 / 24.7 |
|   100,000 |           200 |      746.6 / 766.2 |      107.4 / 122.7 |
| 1,000,000 |             0 |  6,993.2 / 7,166.4 |          3.0 / 6.1 |
| 1,000,000 |             5 |  7,225.5 / 9,227.8 |        10.0 / 11.1 |
| 1,000,000 |            20 |  7,218.5 / 7,664.5 |        21.5 / 28.3 |
| 1,000,000 |           200 |  7,276.5 / 7,569.5 |      129.2 / 145.2 |

Each version and catalog size runs sequentially in its own Node process. The timer covers the public `recommend` call for ten IDs. Each history length uses 20 warmups and 100 measured calls, with nearest-rank percentiles. All 1,600 measured lists matched in order, including all 16,000 scores. Scored calls run outside the timing window. Each list also has ten distinct IDs and honors history and explicit exclusions.

|   Catalog | 0.2 / 0.3 fit (ms) | 0.2 / 0.3 peak through serving (MiB) | 0.3 peak through restore (MiB) | 0.3 snapshot (MiB) | 0.3 serialize / restore (ms) |
| --------: | -----------------: | -----------------------------------: | -----------------------------: | -----------------: | ---------------------------: |
|     1,000 |          6.7 / 6.7 |                          90.2 / 91.3 |                           92.8 |               0.05 |                    0.4 / 0.8 |
|    10,000 |        21.6 / 22.8 |                          96.0 / 96.9 |                           97.6 |               0.47 |                    2.1 / 4.7 |
|   100,000 |      152.0 / 203.2 |                        134.3 / 137.1 |                          142.3 |               4.76 |                  18.0 / 42.1 |
| 1,000,000 |  3,558.6 / 4,114.0 |                        519.2 / 524.6 |                          575.8 |              48.53 |                170.1 / 483.3 |

Fit time includes first-use Wasm initialization. Peak RSS is the process high-water mark and includes fixture generation and fitting. Core 0.3 serializes in memory, disposes the original model, then restores in the same initialized Node process. The restore check repeats every measured query and verifies exact IDs and scores against the fitted model. Core 0.2 has no snapshot API. The results describe single-process synthetic workloads. Catalogs with denser transitions can reach the 64 MiB snapshot limit sooner.

To reproduce, build the engine and core at `a97f829` in a separate checkout, then build the current engine and core. Point `SCALE_BASELINE` at the baseline checkout's built `core` directory and run this from the current repository root.

```sh
SCALE_BASELINE=/path/to/baseline/core node benchmarks/scale.ts > /tmp/open-recommender-scale.json
```

## MovieLens 100K chronological holdout

Native Rust, the Node Wasm package and Python Embedded independently fit the same data with the `ml1m` profile. All **106 ordered top tens** and all **1,060 float32 scores** matched across the three OpenRecommender runtimes. The [Spotify reference on Linux x86-64](movielens-linux.json) produced the same ranking digest under CPython 3.10.12 and NumPy 1.26.4. The pinned Spotify reference on macOS ARM64 also returned the same 106 ordered lists, with 1,044 of 1,060 scores matching at the float32 bit level. [Aggregate results](movielens.json) include the input and ranking digests.

| Method                  | Hits | Hit@10 | NDCG@10 | Distinct recommended movies |
| ----------------------- | ---: | -----: | ------: | --------------------------: |
| Last-item transitions   |   10 |  9.43% | 0.04197 |                         386 |
| Training popularity     |    9 |  8.49% | 0.04746 |                          76 |
| PCTM with ML1M settings |    7 |  6.60% | 0.03427 |                         532 |

Each rating counts as one interaction regardless of its star value. Sort by timestamp and break ties by source row order. The timestamp at zero-based rank 80,000 is the global cutoff, March 7, 1998 at 02:21:09 UTC. Training stops strictly before that time, retaining 79,999 ratings, 751 users and 1,616 movies. Score only the first rating per user from the cutoff onward. Of 301 users with a holdout, 192 had no training history and three returning users rated a movie absent from training. All three methods exclude previously rated movies. The transition baseline counts immediate successors of the most recently rated movie within each training history. It breaks ties by training popularity and then ascending numeric ID, so unseen transitions fall back to popularity. Popularity ranks by training count, using ascending numeric movie IDs for ties.

This independent split uses MovieLens 100K and measures next observed ratings for the 106 eligible users. Same-second rating order comes from the file. The result describes one small temporal holdout with a large cold-start share.

From the repository root, install workspace dependencies, use Node 26 and install Python Embedded as described in the [Python README](../python/README.md). Download the archive for local research and review its [usage terms](https://files.grouplens.org/datasets/movielens/ml-100k/README) first. The runner verifies its SHA-256 before opening the ratings file.

```sh
mkdir -p .tools
curl -fL https://files.grouplens.org/datasets/movielens/ml-100k.zip -o .tools/ml-100k.zip
cargo build --release --locked
pnpm build:engine
pnpm --filter @open-recommender/core build
python benchmarks/movielens.py .tools/ml-100k.zip
```

For the optional Spotify comparison, use the pinned checkout and dependency versions in [Reproduce locally](#reproduce-locally). Add `--spotify .tools/probes` to compare against all three runtimes or use `--spotify-only .tools/probes` in a separate reference environment and compare its SHA-256 digest with the native digest. This mode needs the pinned Python dependencies and neither the Python Embedded package nor the built engines.

MovieLens 100K was collected by GroupLens Research at the University of Minnesota. Cite F. Maxwell Harper and Joseph A. Konstan, _The MovieLens Datasets: History and Context_, ACM TIIS 5(4), 2015. [Dataset](https://grouplens.org/datasets/movielens/100k/) and [DOI](https://doi.org/10.1145/2827872).

## Check PCTM against Spotify Research

OpenRecommender implements the Probabilistic Collaborative Transition Model from Aleksandr V. Petrov et al., [Do Sequential Recommendation Benchmarks Really Require Higher-Order Sequence Modelling?](https://arxiv.org/abs/2608.19833), RecSys 2026. The Rust implementation is independent. [The comparison](pctm.py) runs the authors’ [Python code](https://github.com/spotify-research/sequential-capacity-probes/blob/705710f78abd613cd8ee139f7435d813eef2f8ab/src/capacity_probes/models/pctm.py) and checks every ordered top ten from both native Rust and WebAssembly.

### What matched

The authors’ code on Linux x86-64, native Rust and Wasm returned the same **181,357 ordered top tens** across the Amazon and KuaiRand holdouts below. The [separate replay](#final-day-before-a-weekly-refresh) adds 28,406 personalized predictions with changing histories. This counts predictions, including repeated viewers across runs. The [authors’ run metadata](https://github.com/spotify-research/sequential-capacity-probes/blob/705710f78abd613cd8ee139f7435d813eef2f8ab/artifacts/table1-clean-room/model-metadata/beauty/pctm.json) identifies Linux x86-64 as the reference platform.

All **1,813,570 returned scores** matched the Linux reference bit for bit in float32, including 274,100 with the API’s ML1M settings. Native Rust and Wasm emitted identical results. The check rejects any changed ID, rank or score bit, as well as non-finite values. These results cover the returned items on the tested inputs.

### Why the reference platform matters

The same upstream code with NumPy 1.26.4 on macOS ARM64 and Linux x86-64 produced one different ordered list among 19,183 KuaiRand viewers with ML1M. The hit count and NDCG stayed the same. Small rounding differences in `log1p` accumulate when a viewer watches items repeatedly. Even the last bit can break a near tie.

The [Rust logarithm](../engine/src/evidence.rs) uses the float32 evaluation order of [Sun’s log1p in glibc 2.35](https://github.com/bminor/glibc/blob/release/2.35/master/sysdeps/ieee754/flt-32/s_log1pf.c) for nonnegative transition evidence. A float64 logarithm rounded to float32 changed one list. The standard Rust libm float32 implementation matched all lists but differed on 289 scores. We check against the Linux x86-64 reference on Ubuntu 24.04 (glibc 2.39, Python 3.10.12, NumPy 1.26.4). Running the same Python code on another platform may fail the strict comparison even when the engine is unchanged.

### Original paper splits

We reproduced the three Amazon PCTM rows of [Table 1](https://arxiv.org/html/2608.19833v1). For each dataset, we used its own frozen settings and compared the ten ordered recommendations for each eligible user. All **77,215 lists** agreed with the authors’ Python code. RecTools 0.13.0 returned the published NDCG@10 values to four decimals. Each holdout contains the last eligible interaction per user, as determined by the original split builder. These are product interactions. The video evaluation below uses a different protocol.

| Dataset | Training rows | Matching lists | Recall@10 | NDCG@10 |  Paper |
| ------- | ------------: | -------------: | --------: | ------: | -----: |
| Beauty  |       176,139 |         22,311 |   0.09982 |  0.0635 | 0.0635 |
| Sports  |       260,739 |         35,539 |   0.06157 |  0.0368 | 0.0368 |
| Toys    |       148,185 |         19,365 |   0.11304 |  0.0738 | 0.0738 |

The [reference checks](pctm.py) validate both split hashes and row counts against the [manifest](https://github.com/spotify-research/sequential-capacity-probes/blob/705710f78abd613cd8ee139f7435d813eef2f8ab/data/manifest.json), compare lists directly and verify NDCG@10 and Recall@10 against the authors’ [run metadata](https://github.com/spotify-research/sequential-capacity-probes/tree/705710f78abd613cd8ee139f7435d813eef2f8ab/artifacts/table1-clean-room/model-metadata) within 1e-12. The [local results](pctm-paper.json) include ordered-list digests. We have not run the original MovieLens datasets or the paper’s other models. [Run the Amazon comparison](#reproduce-the-amazon-results).

### KuaiRand-Pure

All 95,915 lists matched. Each of the five [published configurations](https://github.com/spotify-research/sequential-capacity-probes/blob/705710f78abd613cd8ee139f7435d813eef2f8ab/configs/table1.json) ran on the same 19,183 returning viewers in KuaiRand-Pure. This checks implementation agreement on the [split below](#frozen-protocol).

| Profile                       | Matching lists |  Hits | Hit@10 | NDCG@10 | Distinct IDs |
| ----------------------------- | -------------: | ----: | -----: | ------: | -----------: |
| ml1m (API and fictional demo) |         19,183 | 1,397 |  7.28% | 0.03738 |        5,664 |
| ml20m                         |         19,183 |   926 |  4.83% | 0.02462 |        6,332 |
| beauty                        |         19,183 | 1,491 |  7.77% | 0.04039 |        2,692 |
| sports                        |         19,183 | 1,502 |  7.83% | 0.04082 |        1,292 |
| toys                          |         19,183 | 1,478 |  7.70% | 0.03978 |        1,500 |

The service uses the published MovieLens 1M parameters without tuning on KuaiRand. It ranks all training items, scores up to 200 recent watches and excludes all previously watched items. The [stored results](pctm.json) include a SHA-256 digest of each ordered matrix of little-endian 64-bit IDs. [Synthetic inputs](pctm-fixture.json) also exercise the engine and HTTP API without downloading the dataset.

### Fewer watches

With the same ML1M settings, seven-day popularity won five of the six smaller [samples](#size-sensitivity) by Hit@10. Each cell counts viewers whose next video appeared in the first ten suggestions. The 8,227 additional PCTM lists matched the authors’ implementation in both Rust and Wasm. The samples can overlap. Compare the two methods within each row.

| Watches | Seed | Eligible | Popularity hits | PCTM hits |
| ------- | ---- | -------: | --------------: | --------: |
| 5,000   | 42   |      177 |              56 |        27 |
| 5,000   | 73   |      132 |              36 |        17 |
| 5,000   | 123  |      167 |              66 |        12 |
| 50,000  | 42   |    2,509 |             145 |       147 |
| 50,000  | 73   |    2,674 |             242 |       219 |
| 50,000  | 123  |    2,568 |             209 |       169 |

## Later dates with a frozen baseline

**PCTM passed the proposed quality check on the full sample. Neither smaller size passed consistently.** The [protocol](holdout.md) fixes how to pick the simple baseline and which viewers to compare. We used May 3–5 only to choose between 24-hour popularity, seven-day popularity and last-video transitions. The strongest validation baseline was 24-hour popularity for the full catalog and seven-day popularity for both smaller sizes. We kept those choices for May 6–8. The [aggregate file](holdout.json) reports all three simple methods and their catalog coverage.

In each row we predicted each eligible viewer’s first watch once, with a model frozen at midnight UTC+8 on May 6. A hit earns more NDCG@10 credit nearer the top. The interval is for **PCTM minus the selected baseline** in NDCG points, using 2,000 paired viewer resamples. We require a relative gain of at least 5% and a positive lower bound for each seed.

| Training watches / seed | Personalized | Eligible | Baseline hits | PCTM hits | Baseline NDCG | PCTM NDCG | Relative gain | 95% interval for difference |
| ----------------------- | -----------: | -------: | ------------: | --------: | ------------: | --------: | ------------: | --------------------------: |
| 431,008                 |        7,964 |    7,947 |           502 |       598 |       0.03378 |   0.03897 |       +15.34% |        +0.00144 to +0.00873 |
| 5,000 / 42              |          839 |       69 |            21 |         9 |       0.15477 |   0.06654 |       −57.00% |        −0.16326 to −0.01967 |
| 5,000 / 73              |          906 |       65 |            14 |         4 |       0.12910 |   0.02607 |       −79.81% |        −0.17036 to −0.04522 |
| 5,000 / 123             |          846 |       81 |            23 |        13 |       0.12163 |   0.07890 |       −35.13% |        −0.10220 to +0.01445 |
| 50,000 / 42             |        2,112 |      833 |            69 |        60 |       0.03624 |   0.03574 |        −1.39% |        −0.01201 to +0.01124 |
| 50,000 / 73             |        2,056 |      922 |            78 |        65 |       0.03519 |   0.04160 |       +18.20% |        −0.00490 to +0.01827 |
| 50,000 / 123            |        2,033 |      910 |            77 |        82 |       0.03503 |   0.04739 |       +35.28% |        +0.00052 to +0.02386 |

Each sample starts with the same 8,105 first requests. The full fit covers 26,016 training viewers and 6,635 videos. We used popularity for 141 viewers without history and PCTM for 7,964 returning viewers. Of those, 13 watched unfitted videos and four watched repeats. This leaves 7,947 eligible viewers. On that group PCTM recommended 4,107 different videos versus 19 for the selected baseline. The command-line comparator uses seven-day popularity, which scored 377 hits here. No first request returned an empty list.

Viewer history also matters. In the full fit, PCTM scored 0.04774 versus 0.03589 for viewers with 1–5 watches and 0.04663 versus 0.03638 with 6–20. At 21 or more watches the baseline scored slightly higher, 0.03085 versus 0.02963. These subgroups are descriptive. Restricting the small catalogs leaves many targets outside them. For example, among the 839 personalized requests at 5,000 watches with seed 42, just 69 had an eligible answer. Nine hits correspond to 13.04% of eligible viewers and 1.07% of all returning viewers.

### Compare your own history

[`pnpm compare`](../site/src/content/docs/docs/data.mdx) runs the serving code twice on the same local SQLite snapshot. The default baseline is seven-day popularity. It makes one prediction per viewer at the cutoff and reports the first watch at or after it, including repeat watches and unseen targets. Use `allRequests` to count empty lists and cold starts. The top-level scores use only returning viewers with a new target in the training catalog.

For example, replaying the 431,008-watch sample above gives 598 hits for PCTM and 377 for seven-day popularity among 7,947 eligible viewers. The 502 baseline hits in the table use **one-day** popularity. With seven-day popularity, PCTM puts the answer higher for 484 viewers, lower for 282, and earns equal credit for 7,181, including shared misses. Across all 8,105 first requests the two systems hit 609 and 388 times. Both use seven-day popularity for the 141 cold viewers.

To choose a baseline before scoring the test data, provide an earlier cutoff. For the full sample above, use a JSONL file containing qualifying watches through May 8 in UTC+8.

```sh
pnpm compare history.jsonl 2022-05-05T16:00:00Z --validate-from 2022-05-02T16:00:00Z
```

The validation period had 8,603 eligible viewers. One-day popularity won with NDCG@10 of 0.03387, ahead of seven-day popularity (0.03161) and last-video transitions (0.02270). After refitting, PCTM scored 0.03897 against 0.03378 on the test period, a 15.34% relative gain. Look under `validation.test.paired` for this comparison. The top-level `paired` field still compares with seven-day popularity. The CLI chooses a baseline for one input. The smaller research samples use one choice per size averaged across three seeds.

The local paired interval resamples eligible viewers 2,000 times in UTF-8 ID order using xorshift32 seeded with 422 and rejection sampling. It linearly interpolates the 2.5th and 97.5th percentiles of the mean NDCG@10 differences. The [frozen study](holdout.md) uses NumPy's generator, so the interval endpoints can differ. These comparisons measure next-watch prediction from past behavior. They cannot establish a change in actual plays.

### Does model age matter at equal volume?

On each of May 6, 7 and 8 we compared fresh and six-day-old fits with the same training viewers and watch count per viewer. The pairs used 396,365, 403,092 and 400,371 watches per fit respectively. We predicted the first watch of each day with the same current history for both models. Each viewer gets one vote by averaging over their active days, including misses and cold starts. Mean NDCG@10 was 0.03987 for the fresh model and 0.03713 for the older one, down 6.88%. The paired 95% interval for older minus fresh was −0.00418 to −0.00127. The underlying videos and their popularity still changed. These three dates cannot establish the best refresh interval or an increase in live plays.

The seven fixed fits and six age comparisons added 36,954 personalized top tens and 369,540 scores. All matched the authors’ Linux x86-64 code with the changing input histories described in the [protocol](holdout.md). After [preparing the engines and inputs](#reproduce-locally), run the tests and full comparison.

```sh
uv run --no-project --python 3.10.12 --script benchmarks/test_holdout.py
uv run --no-project --python 3.10.12 --script benchmarks/holdout.py .tools/probes .tools/KuaiRand-Pure.tar.gz
```

## Earlier experiment and baselines

For the earlier approximation, the frozen Python experiment, native Rust engine and WebAssembly engine agreed on all ten IDs in order for every eligible viewer, with and without the demo filter. The small samples also matched. That is 54,820 ranking comparisons across 14 model runs, including repeated viewers.

| Original evaluation                         | Hits out of 19,183 | Hit@10 | NDCG@10 | Distinct IDs |
| ------------------------------------------- | -----------------: | -----: | ------: | -----------: |
| Seven-day popularity                        |              1,150 |  5.99% | 0.03067 |           21 |
| One-day popularity                          |              1,139 |  5.94% | 0.02632 |           20 |
| Last-item transition                        |                838 |  4.37% | 0.02277 |        3,647 |
| PCTM approximation                          |              1,448 |  7.55% | 0.03921 |        1,659 |
| Demo filter, at least five viewers per link |              1,469 |  7.66% | 0.04000 |          823 |

The filter yielded 21 more hits overall and roughly halved exposure breadth. A service with sparse watch histories may do better with popularity.

## Reproduce locally

Use Linux x86-64 with glibc (tested on Ubuntu 24.04). Build the [engine](../engine/README.md) and install uv. For consistent NumPy math, CI uses one BLAS thread and disables AVX-512 dispatch on hosts that advertise it. Run these commands from the repository root. The experiment uses Python only for offline reference calculations. Native Rust and Wasm train independently on the same inputs. A model difference or ranking mismatch fails the run. No viewer histories are committed.

```sh
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
if grep -qw avx512f /proc/cpuinfo; then export NPY_DISABLE_CPU_FEATURES=AVX512F,AVX512_SKX; fi
mkdir -p .tools
curl -fL https://zenodo.org/records/10439422/files/KuaiRand-Pure.tar.gz -o .tools/KuaiRand-Pure.tar.gz
cargo build --release --locked
pnpm build:engine
git clone https://github.com/spotify-research/sequential-capacity-probes.git .tools/probes
git -C .tools/probes checkout --detach 705710f78abd613cd8ee139f7435d813eef2f8ab
uv run --no-project --python 3.10.12 --script benchmarks/pctm.py .tools/probes
uv run --no-project --python 3.10.12 --script benchmarks/pctm.py .tools/probes .tools/KuaiRand-Pure.tar.gz
pnpm benchmark .tools/KuaiRand-Pure.tar.gz
```

Run `pctm.py` with just the pinned checkout to skip dataset downloads. It checks the synthetic API example and histories of 1–201 watches with repeated items, more than 100 successors and a previously watched item outside the scoring window. These 1,010 extra lists do not count toward the dataset totals.

The pull request workflow runs the synthetic comparison, which also checks all limits 1–50 for histories of lengths 1–201 and five profiles. Each of the 50,250 lists must be a prefix of the authors’ ranking for the complete unseen set. Scores are checked once per unseen candidate (25,750 total). [An independent dense calculation](equations.py) evaluates equations 1–3 in float64 and verifies the order and the reduction to Algorithm 2 after subtracting the candidate-independent term. The [algebraic proof](../engine/README.md#verification-scope) and the floating-point comparisons test different properties.

The final command evaluates the earlier approximation and baselines. It verifies the input SHA-256 and [reference metrics](expected.json), then writes `benchmarks/dist/results.json`. To rebuild the optional local demo, also download the first 1,120,001 bytes of the [category file](https://zenodo.org/records/18159199). Its hash is checked separately.

```sh
curl -fL --range 0-1120000 --max-filesize 1120001 https://zenodo.org/records/18159199/files/kuairand_video_categories.csv -o .tools/categories.part
pnpm benchmark .tools/KuaiRand-Pure.tar.gz .tools/categories.part
pnpm build:kuairand
pnpm --filter @open-recommender/site exec astro preview --host 127.0.0.1 --outDir .tools/kuairand
```

The local research build writes to `site/.tools/kuairand/`. The default `pnpm build:site` always uses fictional histories, even if an earlier experiment left a snapshot in `site/public`. Keep the research build private until the distribution conditions are resolved.

### Reproduce the Amazon results

Use the built engines and pinned `.tools/probes` checkout from [Reproduce locally](#reproduce-locally). You can skip the KuaiRand download and both KuaiRand runs. The commands below prepare only the three Amazon datasets from the [S3Rec inputs](https://github.com/RUCAIBox/CIKM2020-S3Rec/tree/2a81540ae18615d88ef88227b0c066e5b74781e5/data) using the authors’ pinned eSASRec dependency. Keep the data outside your release and review the original dataset terms before use.

```sh
(
  cd .tools/probes
  export PYTHONPATH="$PWD/src"
  uv run --no-project --python 3.10 scripts/setup_dependency.py
  uv run --no-project --python 3.10 \
    --with numpy==1.26.4 --with pandas==2.3.3 --with scipy==1.12.0 \
    --with rectools==0.13.0 --with PyYAML==6.0.2 --with requests==2.34.2 \
    scripts/prepare_data.py --source public --datasets s3_beauty s3_sports s3_toys
)
uv run --no-project --python 3.10.12 --script benchmarks/pctm.py .tools/probes .tools/probes/data/processed \
  --table1 beauty sports toys
```

A changed split, a missing user, any ordered-list mismatch or a changed reference metric fails the command. Run a single dataset by passing just its name after `--table1`.

## Frozen protocol

Use the ordinary KuaiRand-Pure feed logs and retain positive-duration, non-random long views. Deduplicate identical timestamp, viewer and video tuples. Remove every ambiguous multi-video timestamp for that viewer. All dates are UTC+8.

Train on April 8–21, 2022. The training set has 353,332 watches from 24,826 viewers across 6,513 videos. Freeze the model on April 22. Use only the first observed qualifying watch through May 5. Of 20,448 viewers, exclude 1,190 without history, 68 with unknown targets and seven repeat targets. Never substitute a later answer. Exclude watched videos from all methods.

The [PCTM approximation](https://github.com/spotify-research/sequential-capacity-probes/blob/705710f78abd613cd8ee139f7435d813eef2f8ab/src/capacity_probes/models/pctm.py) accumulates forward links with weight 1/d at distances 1–20. Keep the strongest 100 targets per source. Compute log(1 + count × catalog size / 150). The newest seven watches receive 80% of the weight with decay 0.6. Spread the remainder uniformly over up to 13 older watches. With seven or fewer watches normalize the decaying weights to one. Ties use SHA-256 of the external ID. Popularity fills gaps. Demo links require five different viewers after truncation. Display labels and durations do not enter scoring.

## Size sensitivity

Select a training-only catalog by seeded hash order, capped at 500 or 3,000 IDs. Then sample whole viewer histories within that catalog in seeded order up to the watch budget. Keep the same first test target and report exclusions. Compare NDCG@10 within a row. The baseline is the strongest simple method observed on that sample. These are exploratory results. Intervals use 2,000 paired viewer resamples conditional on the chosen baseline. The final column measures relative change from removing the candidate cap to applying it.

| Watches / seed | Videos | Eligible | Baseline | Baseline score | Personal score | 95% interval for difference | Cap effect |
| -------------- | -----: | -------: | -------- | -------------: | -------------: | --------------------------: | ---------: |
| 5,000 / 42     |    394 |      177 | 1 day    |        0.14374 |        0.14755 |        −0.04079 to +0.05075 |      0.00% |
| 5,000 / 73     |    385 |      132 | 7 days   |        0.15129 |        0.16987 |        −0.02174 to +0.06108 |      0.00% |
| 5,000 / 123    |    376 |      167 | 1 day    |        0.19700 |        0.14065 |        −0.10541 to −0.00859 |      0.00% |
| 50,000 / 42    |  2,553 |    2,509 | 1 day    |        0.03484 |        0.03827 |        −0.00349 to +0.01034 |     −1.32% |
| 50,000 / 73    |  2,535 |    2,674 | 7 days   |        0.05049 |        0.06579 |        +0.00852 to +0.02262 |     +1.17% |
| 50,000 / 123   |  2,559 |    2,568 | 7 days   |        0.03973 |        0.04947 |        +0.00359 to +0.01604 |     −4.34% |

The 100-candidate cap missed the proposed 2% loss budget in one 50,000-watch sample. Reassess it on an independent time period before enabling personalization by default. Existing feed rankings shaped the observed short-video histories. This test cannot establish click or play uplift on a live service.

## History length and candidate width

**Keep personalization opt-in.** At 5,000 watches, seven-day popularity beat every personalized setting on mean NDCG@10. At 50,000 watches, the earlier 20-watch, 100-candidate policy improved mean NDCG@10, but each seed’s paired interval included zero. Its worst loss against uncapped scoring was 3.23%.

After building both engines, run the separate offline experiment.

```sh
uv run --no-project --script benchmarks/sensitivity.py .tools/KuaiRand-Pure.tar.gz
```

Use only the original training period. Train through April 15 and choose the simple baseline with the highest mean NDCG@10 on April 16–18 for each budget. Freeze that choice, then resample and refit through April 18. Score the first qualifying watch per viewer on April 19–21 with the same eligibility rules. Seeds 42, 73 and 123 have equal weight and may overlap. This is exploratory validation within a previously studied period.

| Watches | Frozen baseline      | Eligible per seed     | Baseline NDCG / Hit / coverage | 20 × 100 NDCG / Hit / coverage |
| ------- | -------------------- | --------------------- | ------------------------------ | ------------------------------ |
| 5,000   | Last-item transition | 90 / 89 / 100         | 0.09383 / 19.77% / 38.52%      | 0.12382 / 24.26% / 38.00%      |
| 50,000  | One-day popularity   | 1,416 / 1,544 / 1,437 | 0.04214 / 7.71% / 0.66%        | 0.05038 / 9.68% / 28.53%       |

All metrics use the top ten. Coverage measures distinct recommended IDs divided by the sampled training catalog. The four width columns show mean NDCG@10. Width limits the candidate list **per source** before scoring. The last column reports the worst relative change at width 100 versus all candidates at the same history length.

| Watches | Recent |      32 |      64 |     100 |     All | Worst at 100 |
| ------- | -----: | ------: | ------: | ------: | ------: | -----------: |
| 5,000   |      5 | 0.12645 | 0.12382 | 0.12382 | 0.12382 |        0.00% |
| 5,000   |     20 | 0.12522 | 0.12382 | 0.12382 | 0.12382 |        0.00% |
| 5,000   |     50 | 0.12522 | 0.12382 | 0.12382 | 0.12382 |        0.00% |
| 50,000  |      5 | 0.04523 | 0.04641 | 0.04776 | 0.04723 |       −1.69% |
| 50,000  |     20 | 0.04726 | 0.04929 | 0.05038 | 0.04992 |       −3.23% |
| 50,000  |     50 | 0.04732 | 0.04945 | 0.05033 | 0.05014 |       −3.15% |

Vary only the scoring history. Keep the training distance at 20 and exclude all previously watched videos. The 5- and 50-watch settings use the Python reference. At 20 watches, Python, Rust and Wasm agreed on all 18,704 rankings across four widths. The longest eligible histories were eight watches in the smaller samples and 43 in the larger ones.

The proposed screen requires ≥5% relative NDCG gain over the frozen baseline, a positive lower bound from 2,000 paired viewer resamples (95% interval) and ≤2% loss from capping. At 20 × 100, two of three small samples and none of the larger samples passed. Seven-day popularity scored 0.12731 in the smaller samples, showing how the strongest baseline changed between periods. Intervals are per seed and unadjusted for multiple comparisons.

Across all 10,067 first watches per sample, including excluded viewers, the 20 × 100 policy supplied at least one personalized item for 11.8–12.4% of requests at 5,000 watches and 30.6–32.0% at 50,000. Popularity filled all remaining slots. Eighteen targets were absent even from the unsampled training catalog. The synthetic sampling creates many cold starts. See `benchmarks/dist/sensitivity.json` for exclusions, cold starts, history groups, fallback counts, intervals and all candidate comparisons.

## Final day before a weekly refresh

With the same pinned checkout and engines as [the holdouts](#reproduce-locally), run the rolling experiment. The first command uses only synthetic watches, as in CI. The second checks the [daily results and ordered-list hashes](replay.json). Include `--api` to send recommendations and subsequent watches through the local HTTP handlers and compare each ordered response. This additional check rebuilds six in-memory SQLite databases.

```sh
uv run --no-project --python 3.10.12 --script benchmarks/replay.py .tools/probes
uv run --no-project --python 3.10.12 --script benchmarks/replay.py .tools/probes .tools/KuaiRand-Pure.tar.gz --api
```

Predict each next long view immediately before it happens. Then append the watch to that viewer’s history. The fresh PCTM model trains at midnight UTC+8. Its comparison model trains six days earlier. Each fit sees up to 28 days of prior events, limited by the start of the archive. Both use the authors’ ML1M settings and the full catalog from their own fit. Both score up to 200 recent watches and exclude every previously watched video in the retained history.

The authors’ experiments use fixed histories. For this service experiment we update the input to their history and scoring functions. A video new since training occupies its real position in the history but adds no transition evidence. Seven-day popularity is recomputed hourly, using only past watches. It supplies the baseline and the recommendations for 212 requests without history.

| 2022            | Watches | Viewers | Popular NDCG@10 |   Fresh | Six days old | Relative change |
| --------------- | ------: | ------: | --------------: | ------: | -----------: | --------------: |
| Apr 28          |   3,971 |   3,269 |         0.02748 | 0.04002 |      0.03606 |          −9.89% |
| May 1           |   6,477 |   4,539 |         0.02991 | 0.05016 |      0.04602 |          −8.25% |
| May 5           |   3,967 |   3,126 |         0.03044 | 0.04214 |      0.04064 |          −3.57% |
| Pooled by watch |  14,415 |   8,943 |         0.02939 | 0.04516 |      0.04180 |          −7.45% |

All 14,415 watches count, including seven repeats. Of these, 3,481 predictions had earlier history from the same day. Popularity, fresh and older models hit 839, 1,274 and 1,167 targets respectively. Each model issued 14,203 personalized lists. Across both, all 28,406 lists and 284,060 returned scores matched the authors’ Linux implementation. The 424 popularity responses are separate from that comparison.

The older fit scored lower on all three dates. It also saw fewer watches, including 353,332 versus 387,703 on April 28. We cannot separate the effects of age and training volume here. Viewers recur and the dates overlap the frozen experiment. Test another period before choosing a refresh schedule.

## Attribution

Chongming Gao et al., [KuaiRand](https://kuairand.com/), CIKM 2022, [DOI](https://doi.org/10.1145/3511808.3557624), [archive](https://zenodo.org/records/10439422) and [additional labels](https://zenodo.org/records/18159199). We filtered watches, translated categories and aggregated relationships. We apply the archive's [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) to these derived results and demo data. The record metadata and bundled license differ. Verify terms before redistribution. No raw watches or videos are included.

## Sustained SQLite load during retraining

From a checkout with the engine built, run `bash scripts/soak.sh > soak.jsonl` with Bash, Node, curl, OpenSSL and ps on Linux or macOS. Use a writable temporary directory. Avoid crossing a UTC month boundary because the usage counter resets. The default is 30 minutes plus the last round. Set `SOAK_SECONDS=60` for a short check.

The script creates a private temporary SQLite file, fits 20,000 synthetic interactions and starts the actual server on a loopback port. Each round uses a fresh client process with ten persistent connections, ten warmups and 10,000 timed recommendations. Every tenth round starts a background fit. The script checks the result digest, usage count and model version after every round. Each JSON line reports round latency and server RSS sampled between rounds. RSS samples can miss peaks. Round percentiles do not measure the percentile over the full run.

Run `node --test tests/recovery.test.ts` separately to interrupt a server during mixed writes, replay requests and check the recovered SQLite database. This simulates process termination on an intact disk. It cannot establish durability after storage loss.

## v0.23 comparison

[Raw runs and result hashes](scale-v023.json) compare the 7dae168 baseline and v0.23 on the same Apple M4 Pro. Use separate checkouts, copy the new `engine/examples/scale.rs` into the old checkout, and run these commands in each.

```sh
cargo build --locked --release --example scale
/usr/bin/time -l target/release/examples/scale
pnpm build:engine && pnpm build:core
node benchmarks/scale.ts --worker core 1000000
```

Alternate native binaries for five runs each, reversing the order each round. Report medians of the per-run measurements. The ml1m model sees 20,000 synthetic histories of 50 uniform draws from 50,000 IDs. Input generation precedes the fit timer. Each history length uses 100 warmups and 1,000 timed top-ten queries. The two hashes cover ordered IDs and little-endian score bits including warmups. macOS reports peak process RSS in bytes, including inputs, fitting and queries.

Run the Node worker three times per build on the sparse dataset described above. Its serving peak includes setup and fit, before serialization. The worker digest covers ordered results with scores for all four history lengths. These synthetic timings exclude HTTP and database access. The dense buffer uses O(K) space with O(NK) worst-case comparisons and shifts for N items and K at most 50. Ascending scores can require many shifts.

## PostgreSQL scale-out

[Measured batches](postgres.json) compare the same shared-lock server with two PostgreSQL transfer formats. The control uses the default hex representation of binary fields. The other runs return the catalog as UTF-8 and transition rows as Base64, decode before verification and retain the original signed bytes in storage. The two formats returned identical ordered top 10 IDs for all 6,000 measured requests against the previous JSON model reference.

| Servers | Control requests/s | New requests/s | Control p95 (ms) | New p95 (ms) |
| ------: | -----------------: | -------------: | ---------------: | -----------: |
|       1 |              118.9 |          148.3 |            166.7 |        139.6 |
|       2 |              199.4 |          240.0 |            124.9 |        106.8 |
|       4 |              270.6 |          290.3 |            109.9 |        108.5 |

On one Apple M4 Pro, Node 26.15.0 servers and PostgreSQL 18 shared a Docker Linux network namespace. PostgreSQL used tmpfs. Each server used the default four-connection pool. The client reused 16 loopback HTTP connections split evenly across servers. There were no retries, quotas, external load balancers or concurrent event writes.

Train the ml20m profile on all 20,000,263 MovieLens 20M ratings in per-user time order, retaining file order for ties. For each history length (1, 5, 20, 50, 200), select 100 evenly spaced users with enough events and replay the last events inside the retention window. Keep this lookup fixture separate from the training data. Request user index `(137 * i) % 500` in length-major order. After 32 warmups, time 167, 167 and 166 requests in succession through JSON parsing. Run 1, 2 and 4 instances for each pass in control, new, new, control order. Each cell is the median of six batch measurements, with nearest-rank p95 computed per batch.

The catalog field took 345,580 bytes instead of 691,162. Summed over the 27,600 source lookups, encoded transition fields took 1,577,577,123 bytes instead of 2,335,653,344. These SQL field lengths exclude protocol overhead. A short single-host run cannot predict cross-host latency, durable storage costs or sustained capacity. In a separate lock experiment with the app on macOS and the database behind Docker port forwarding, adding servers increased p95. Check tail latency on your own network.

## TypeScript SDK

Run from the repository root on Node.js 26.15.0. Each invocation starts a separate client and a fresh local SQLite server with 1,000 synthetic users, 20 interactions each and 10,000 items. Both clients request ten IDs with a fresh idempotency key and a five-second timeout. The SDK uses its default retry policy. A failed logical call fails the run.

```sh
pnpm build:engine
for n in 1 10; do
  for client in sdk fetch fetch sdk sdk fetch fetch sdk; do
    BENCH_CLIENT=$client BENCH_CONCURRENCY=$n node benchmarks/http.ts
  done
done
```

[Recorded runs](sdk.json) follow the loop order. Compare orderedResultsSha256 across all runs before comparing timings. Each run excludes 100 sequential warmups, then times 1,000 calls through JSON decoding with up to n requests in flight. Throughput includes the harness checks. For each client and concurrency, take the median of each metric across four runs (average the middle two). These are warm loopback results. Neither setup time nor internet latency is included.

## Storage failure drills

Build the current server with `docker build -t open-recommender:local .`, then run `bash scripts/test-resilience.sh` with Docker, Bash, OpenSSL and curl. Pass a local image tag as the first argument to test another build. The script starts disposable containers on a private test network with loopback HTTP ports. It fills an 8 MiB SQLite tmpfs, kills one of two API instances, pauses PostgreSQL, disconnects its network, exhausts its connection slots and restarts it. It checks readiness, recovery and event replay against the surviving database. This tests application failover with a single PostgreSQL server. It does not promote a replica.

### Local resilience observations

On macOS, a single SQLite process at commit `0af199e` served 863,270 loopback requests over 24 hours. The client sent batches of ten approximately once per second across 1,000 synthetic users and retrained every 600 batches. Across 143 retrainings there were zero HTTP errors and zero changes to each user's ordered item IDs. Sampled server RSS peaked at 217 MiB. Median RSS was 201 MiB in hour two and 148 MiB in the last hour. These samples cannot rule out a leak. The slowest sampled request took 4.0 seconds.

A separate 30-second comparison on the same 10,000-item fixture sent ten requests every 50 ms when the previous batch had finished, retraining every 60 batches. Replacing SQLite's correlated popularity update with a joined update preserved all 10,000 ranks. The median of the maximum request times in complete 60-batch windows dropped from 1,476 ms (six windows) to 82 ms (nine windows). Neither run returned errors or inconsistent rankings. The 24-hour measurement predates this change.

In a separate native Rust test, a reader repeatedly checked MovieLens 25M rankings and score bits against saved results while a second thread loaded the same 853 MiB snapshot and replaced the shared model under a write lock. Three runs took 605–656 ms to load, with reader p95 of 1.28–1.35 ms during loading and peak process RSS up to 2,032 MiB. Budget memory for both models during a swap. These timings exclude HTTP and database work.
