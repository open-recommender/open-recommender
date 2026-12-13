# Recommendation engine

Run from the repository root. The native CLI and WebAssembly module use the same Rust functions.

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

For persisted models, `train` takes `profile: "ml1m"`, `width: 0` and `minSupport: 1`. Store complete rows and the training frequencies together. Supply `rank` with `pctm: { profile, catalog }`, where `catalog` holds all ID–frequency pairs, plus one complete row for every known item in the scoring window. The API also blocks all watches in the retained 28 days and unavailable items. Only requests without history or an active model use the separate popularity and starter lists. Profile-free training remains available for the earlier KuaiRand experiment.

## Verification scope

```sh
z3 -T:10 proofs/pctm.smt2
kani proofs/ranking.rs --exact --harness ranking_contract
cargo anneal setup
cargo anneal verify --request engine/proof-request.json --receipt-out target/eligibility-receipt.json
bash scripts/check-receipt.sh target/eligibility-receipt.json
bash scripts/test-receipt.sh target/eligibility-receipt.json
```

For PCTM, Z3 must print `sat` then `unsat` twice. Each pair checks that the assumptions are satisfiable and that a counterexample is impossible. The [first proof](../proofs/pctm.smt2) factors the posterior in equation 2 into a positive source-only factor and a candidate-dependent factor. Applying the logarithm product rule turns the common factor into an additive term. The second proof verifies the induction step for dropping this term from each history contribution while preserving order and ties. It uses exact real arithmetic. [Numerical comparisons](../benchmarks/README.md#why-the-reference-platform-matters) exercise the actual float32 implementation.

Kani 0.68.0 runs the production selection loop with four ordered symbolic 16-bit IDs, two symbolic exclusions, and an arbitrary 8-bit limit. The returned prefix must match the first distinct eligible IDs, in order.

Anneal 0.2.0-alpha.18 targets only `eligible` on x86-64 Linux. Its contract covers termination and all four exclusion and duplication cases. CI runs the verifier and checks its fresh receipt against the hashes of the Rust source, Lean specification and proof. The receipt must identify `eligible` as body 0, the entry point used in `Spec.specs`. It must also show that `Proof.verify` proves `Expected.claim` for the captured program. CI requires Linux process isolation, kernel replay and no admissions, taints or specification warnings.

The verifier assumes a faithful compiler capture and experimental MIR semantics. It does not prove that the deployed Wasm binary matches the captured source. Floating-point scoring, ID conversion and storage rely on parity and integration tests. Only trust receipts from a known verifier run. The [release check](../README.md#verify-an-official-release) retrieves the receipt from the matching workflow attempt.
