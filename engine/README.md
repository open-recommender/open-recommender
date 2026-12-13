# Recommendation engine

Run from the repository root. The native CLI and WebAssembly module use the same Rust functions.

```sh
cargo test --workspace --locked
cargo build --release --locked
rustup target add wasm32-unknown-unknown
cargo install --locked wasm-bindgen-cli --version 0.2.130
sh scripts/build-engine.sh
```

The CLI accepts one JSON request per line on stdin. The Wasm exports `train` and `rank` accept and return JSON strings.

```sh
echo '{"histories":[["A","B"],["A","C"]],"minSupport":1,"width":100}' | target/release/recommender-engine train
echo '{"history":["A"],"rows":[["A",[["B",0.7]]]],"popular":["D"],"seed":[],"excluded":[],"limit":2}' | target/release/recommender-engine rank
```

Each training history belongs to one viewer, oldest first. Training retains the strongest `width` outgoing edges before filtering by distinct viewer support. Use `width: 0` only for offline comparisons. Ranking scores the latest 20 watches, excludes all supplied history and excluded IDs, then fills open slots from popularity and seed lists. Pass only the relevant rows to keep Wasm memory bounded. The caller enforces project isolation, retention and final catalog eligibility.

## Verification scope

```sh
kani proofs/ranking.rs --exact --harness ranking_contract
cargo anneal setup
cargo anneal verify --request engine/proof-request.json --receipt-out target/eligibility-receipt.json
bash scripts/check-receipt.sh target/eligibility-receipt.json
bash scripts/test-receipt.sh target/eligibility-receipt.json
```

Kani 0.68.0 runs the production selection loop with four ordered symbolic 16-bit IDs, two symbolic exclusions, and an arbitrary 8-bit limit. The returned prefix must match the first distinct eligible IDs, in order.

Anneal 0.2.0-alpha.18 targets only `eligible` on x86-64 Linux. Its contract covers termination and all four exclusion and duplication cases. CI runs the verifier and checks its fresh receipt against the hashes of the Rust source, Lean specification and proof. The receipt must identify `eligible` as body 0, the entry point used in `Spec.specs`. It must also show that `Proof.verify` proves `Expected.claim` for the captured program. CI requires Linux process isolation, kernel replay and no admissions, taints or specification warnings.

The verifier assumes a faithful compiler capture and experimental MIR semantics. It does not prove that the deployed Wasm binary matches the captured source. Floating-point scoring, ID conversion and storage rely on parity and integration tests. Only trust receipts from a known verifier run. The [release check](../README.md#verify-an-official-release) retrieves the receipt from the matching workflow attempt.
