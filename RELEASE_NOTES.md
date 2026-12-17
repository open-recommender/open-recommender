# OpenRecommender 1.0.0

Predict the next item from ordered histories of purchases, reads or plays. Run the HTTP server with SQLite, PostgreSQL, MySQL or MariaDB, or fit a model directly in Node.js, Python, Rust, Go or Java.

- [Get a recommendation with Docker](https://open-recommender.github.io/open-recommender/)
- [Embed the engine](https://open-recommender.github.io/open-recommender/embedded/)
- [Compare recommendations with popularity](https://open-recommender.github.io/open-recommender/data/)

## Embed in Go or Java

The Go and Java packages load the same WASM inside your app process. They train, save, load and query PCTM snapshots from the same Rust engine. See the [embedded guide](https://open-recommender.github.io/open-recommender/embedded/) for the examples and supported runtimes.

## Upgrading

From v0.23, keep the same HTTP requests and format 1 model snapshots. No retraining is required. Rehearse the [server upgrade](https://open-recommender.github.io/open-recommender/operations/#upgrade-and-roll-back) on a restored backup. Before v0.6, the timestamp was called `watchedAt`. Use `occurredAt` in HTTP and JSONL, or `occurred_at` in Python.

The SDK and Node.js core require Node.js 26.15 or later. Python supports CPython 3.10–3.14. Building the engine requires Rust 1.100.1 or later. See the [v1 compatibility policy](https://open-recommender.github.io/open-recommender/project/#v100).

Verify downloaded archives with `shasum -a 256 -c SHA256SUMS` in the directory containing the complete release asset set. Only load trusted model files.
