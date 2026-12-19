//! Reproducible single-process benchmark. Run with cargo run --release --example scale.
use recommender_engine::{Pctm, Profile};
use sha2::{Digest, Sha256};
use std::{hint::black_box, time::Instant};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let users = match std::env::args().nth(1).as_deref() {
        None | Some("1000000") => 20_000,
        Some("10000000") => 200_000,
        _ => return Err("expected 1000000 or 10000000 events".into()),
    };
    let catalog: Vec<_> = (0..50_000).map(|i| format!("item-{i}")).collect();
    let mut state = 42_u32;
    let mut next = || {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        catalog[state as usize % catalog.len()].as_str()
    };
    let histories: Vec<Vec<_>> = (0..users)
        .map(|_| (0..50).map(|_| next()).collect())
        .collect();
    let start = Instant::now();
    let model = Pctm::fit_histories(Profile::Ml1m, &histories)?;
    println!("fit_ms {}", start.elapsed().as_millis());
    for length in [1, 50] {
        let mut samples = Vec::new();
        let mut hash = Sha256::new();
        for (i, history) in histories.iter().take(1100).enumerate() {
            let start = Instant::now();
            let results = black_box(model.recommend_with(&history[..length], &[], 10)?);
            let elapsed = start.elapsed().as_nanos();
            if i >= 100 {
                samples.push(elapsed);
            }
            assert_eq!(results.len(), 10);
            for result in results {
                hash.update(result.id.as_bytes());
                hash.update(result.score.to_le_bytes());
            }
        }
        samples.sort_unstable();
        println!(
            "history {length} p50_ns {} p95_ns {} hash {:?}",
            samples[499],
            samples[949],
            hash.finalize()
        );
    }
    Ok(())
}
