# Recommendation engine

Fit and query a Probabilistic Collaborative Transition Model (PCTM) in a Rust
process, from the native command line or in WebAssembly.

## Embed in Rust

Use Rust 1.100.1 or later. Point your application at the engine directory in a local checkout. Adjust the relative path if needed.

```toml
[dependencies]
recommender-engine = { path = "../open-recommender/engine", default-features = false }
```

```rust
use recommender_engine::{Pctm, PctmError};

fn main() -> Result<(), PctmError> {
    let model = Pctm::fit(&[["A", "B"], ["A", "C"]])?;
    let items = model.recommend(&["A"])?;
    assert_eq!(items.iter().map(|item| item.id).collect::<Vec<_>>(), ["C", "B"]);
    Ok(())
}
```

The native Rust API and Python extension can run without Serde, JSON or WebAssembly. Keep the default `adapters` feature for the CLI, JSON methods and WebAssembly bindings.

Pass one oldest-first history per user when fitting. The fitted model owns its
catalogue and can serve many queries. The default profile is `ml1m`. Use `Pctm::fit_histories(Profile::Beauty, &histories)` to select another profile.
Pass an oldest-first history to `model.recommend(&history)` for up to ten unseen items.
Use `model.recommend_with(&history, &["sold-out"], 3)` for additional exclusions and a limit from 1 to 50. The returned recommendations
contain IDs borrowed from the model and scores for that query. The entire query
history is excluded, and the result can have fewer items than requested.

To use the local release archive, extract `recommender-engine-1.0.0.crate` with `tar -xzf` and point the dependency at the extracted directory using `recommender-engine = { path = "recommender-engine-1.0.0" }`.

Run the embedded example from this repository with
`cargo run -p recommender-engine --example embedded`.

## Save and restore

The same portable, versioned binary works in Rust and Node.js. The byte API accepts snapshots up to 512 MiB. Prefer streaming file I/O for large models. File I/O supports up to 512 MiB with `save` and `load` in Node.js and Python, or `write_to` and `read_from` in Rust. Use a new path for each save and await `Recommender.load(path)` in Node.js. The format has a SHA-256 integrity checksum, not authentication. Deserialize only trusted files. It does not contain viewer histories; store those separately for queries and retraining. Serialization and deserialization return `String` errors.

```rust
use recommender_engine::Pctm;
use std::fs;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let model = Pctm::fit(&[["A", "B"], ["A", "C"]])?;
    let bytes = model.serialize()?;
    fs::write("model.bin", &bytes)?;
    let bytes = fs::read("model.bin")?;
    let restored = Pctm::deserialize(&bytes)?;
    println!("{:?}", restored.recommend(&["A"])?);
    Ok(())
}
```

## Build the CLI and WebAssembly module

Run from the repository root.

```sh
cargo test --workspace --locked
cargo build --release --locked
rustup target add wasm32-unknown-unknown
cargo install --locked wasm-bindgen-cli --version 0.2.130
sh scripts/build-engine.sh
```

## Fit and rank with PCTM

Send one JSON object per line. The first line selects a published parameter set and supplies one oldest-first history per viewer. Each later line is a query against that fixed model.

```sh
target/release/recommender-engine pctm <<'JSON'
{"profile":"ml1m","histories":[["A","B"],["A","C"]]}
{"history":["A"],"limit":2}
JSON
```

The result is `["C","B"]`. Both items have the same score, so ascending SHA-256 of the UTF-8 ID breaks the tie. The optional `excluded` array blocks additional IDs. The engine returns up to `limit` items (1–50) and can return an empty array.

For offline comparisons, add `"withScores": true` to a query to get ordered `[itemId, score]` pairs. Use the scores to order items within the query. They can exceed one. This flag applies to the native `pctm` command and `Pctm.rank` in Wasm. The HTTP API returns IDs only.

The Wasm API takes the same JSON strings. Call `Pctm.fit(training)` once, reuse `model.rank(query)` and call `model.free()` when finished. The five [published profiles](https://github.com/spotify-research/sequential-capacity-probes/blob/705710f78abd613cd8ee139f7435d813eef2f8ab/configs/table1.json) are `ml1m`, `ml20m`, `beauty`, `sports` and `toys`. See the [direct comparison with the authors' implementation](../benchmarks/README.md).

The HTTP API and the fictional browser demo use `ml1m`. Training counts forward transitions up to 20 positions apart, weighted by inverse distance. For each candidate, combine smoothed log evidence from the latest 200 watches and subtract 0.4 times its smoothed log frequency. All training items compete, including those with no direct transition. Exclude the entire supplied watch history.

For persisted models, `train` takes `profile: "ml1m"`, `width: 0` and `minSupport: 1`. Store complete rows and the training frequencies together. Pair each `rows[i][0]` with `frequencies[i]` before reordering. Repeated events count individually. Supply `rank` with `pctm: { profile, catalog }`, where `catalog` holds all ID–frequency pairs, plus one complete row for every known item in the scoring window. The API also blocks all watches in the retained 28 days and unavailable items. Only requests without history or an active model use the separate popularity and starter lists. Profile-free training remains available for the earlier KuaiRand experiment.

## Verification scope

See the [function inventory](../proofs/README.md) for exact proof boundaries and test-only paths. Run these commands from the repository root on x86-64 Linux.

```sh
bash scripts/check-proof-scope.sh
bash scripts/check-lean.sh  # Lean 4.29.0
z3 -T:30 proofs/float.smt2
cargo test --locked --release --lib evidence::exhaustive_log_evidence -- --ignored --exact --nocapture
z3 -T:10 proofs/pctm.smt2
z3 -T:10 proofs/embedded.smt2
z3 -T:10 proofs/frequencies.smt2
kani proofs/ranking.rs --exact --harness ranking_contract
kani proofs/bounds.rs
kani proofs/transitions.rs
kani proofs/order.rs
kani proofs/codec.rs
cargo anneal setup
cargo anneal verify --request engine/proof-request.json --receipt-out target/eligibility-receipt.json
cargo anneal verify --request engine/prior-request.json --receipt-out target/prior-receipt.json
cargo anneal verify --request engine/policy-request.json --receipt-out target/policy-receipt.json
bash scripts/test-receipt.sh target/eligibility-receipt.json eligibility
bash scripts/test-receipt.sh target/prior-receipt.json prior
bash scripts/test-receipt.sh target/policy-receipt.json policy
```

The [frequency check](../proofs/frequencies.smt2) models one append to an item’s position list. It checks the counting invariant and the u32 boundary. Tests exercise the actual index and row order.

For PCTM, Z3 must print `sat` then `unsat` twice. Each pair checks that the assumptions are satisfiable and that a counterexample is impossible. The [first proof](../proofs/pctm.smt2) factors the posterior in equation 2 into a positive source-only factor and a candidate-dependent factor. Applying the logarithm product rule turns the common factor into an additive term. The second proof verifies the induction step for dropping this term from each history contribution while preserving order and ties. It uses exact real arithmetic. [Numerical comparisons](../benchmarks/README.md#why-the-reference-platform-matters) exercise the actual float32 implementation.

Kani 0.68.0 checks the production selection loop with zero to four ordered symbolic 16-bit IDs, two symbolic exclusions and any machine-sized limit. Other harnesses check query bounds, transition windows, repeat counts, binary32 classification and ordering, snapshot budgets, field decoding and profile settings. The general Lean theorems cover the list algorithms and byte format under the [stated assumptions](../proofs/README.md#general-contracts).

Anneal 0.2.0-alpha.18 verifies three selected functions on x86-64 Linux. The eligibility contract covers all four combinations of exclusion and duplication. The prior contract covers all eight combinations of the three flags. The policy contract rules out pruning for PCTM profiles. All require termination and the exact decision. Each isolated request selects body 0. CI checks the selected name, source and Lean hashes, sandbox, kernel replay and absence of taints, admissions and specification warnings.

The verifier assumes a faithful compiler capture and experimental MIR semantics. It does not prove that the deployed Wasm binary matches the captured source. Floating-point scoring, ID conversion and storage rely on parity and integration tests. Only trust receipts from a known verifier run. The [release check](../README.md#verify-an-official-release) retrieves all three receipts from the matching workflow attempt.

The [embedded arithmetic checks](../proofs/embedded.smt2) cover the untouched-candidate cutoff under a common total order and the byte budget for one validated snapshot row. They do not prove the decoder or Rust implementation. Separate tests compare sparse and full ranking score bits, mutate rehashed snapshots and exchange v1 files between native Rust and the packaged Node module.
