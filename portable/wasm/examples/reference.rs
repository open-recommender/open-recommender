//! Produce the MovieLens 1M fixture or measure a MovieLens 25M in-memory model.
use std::{collections::BTreeMap, env, fs, path::Path};

use recommender_engine::{Pctm, Profile};
use serde_json::json;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let arguments: Vec<_> = env::args().collect();
    let ratings = fs::read_to_string(&arguments[1])?;
    let output = Path::new(&arguments[2]);
    fs::create_dir_all(output)?;
    let mut users = BTreeMap::<u32, Vec<(u32, &str)>>::new();
    let mut events = 0;
    let csv = ratings.starts_with("userId,movieId,rating,timestamp");
    let delimiter = if csv { "," } else { "::" };
    for line in ratings.lines().skip(usize::from(csv)) {
        let fields: Vec<_> = line.split(delimiter).collect();
        users
            .entry(fields[0].parse()?)
            .or_default()
            .push((fields[3].parse()?, fields[1]));
        events += 1;
    }
    assert_eq!(events, if csv { 25_000_095 } else { 1_000_209 });
    let histories: Vec<Vec<_>> = users
        .values_mut()
        .map(|events| {
            events.sort_by_key(|(time, _)| *time);
            events.iter().map(|(_, item)| *item).collect()
        })
        .collect();
    let start = std::time::Instant::now();
    let model = Pctm::fit_histories(Profile::Ml1m, &histories)?;
    eprintln!(
        "users={} fit_ms={}",
        histories.len(),
        start.elapsed().as_millis()
    );
    drop(users);
    if csv {
        for length in [1, 20, 200] {
            let eligible: Vec<_> = histories.iter().filter(|h| h.len() >= length).collect();
            let mut times = Vec::new();
            for i in 0..1100 {
                let items = eligible[i * eligible.len() / 1100];
                let history = &items[items.len() - length..];
                let start = std::time::Instant::now();
                let result = model.recommend_with(history, &["1", "2"], 10)?;
                let ns = start.elapsed().as_nanos();
                assert_eq!(result.len(), 10);
                if i >= 100 {
                    times.push(ns);
                }
            }
            times.sort_unstable();
            eprintln!(
                "length={length} p50_ns={} p95_ns={} p99_ns={}",
                times[499], times[949], times[989]
            );
        }
        eprintln!("snapshot={:?}", model.serialize().map(|bytes| bytes.len()));
        return Ok(());
    }
    let bytes = model.serialize()?;
    eprintln!("snapshot_bytes={}", bytes.len());
    fs::write(output.join("model.pctm"), bytes)?;
    let mut fixtures = Vec::new();
    for length in [1, 20, 200] {
        let eligible: Vec<_> = histories
            .iter()
            .filter(|items| items.len() >= length)
            .collect();
        for i in 0..100 {
            let items = &eligible[i * eligible.len() / 100];
            let history = &items[items.len() - length..];
            let excluded = ["1", "2"];
            let expected: Vec<_> = model
                .recommend_with(history, &excluded, 10)?
                .into_iter()
                .map(|item| json!({"id": item.id, "score": item.score}))
                .collect();
            fixtures.push(json!({
                "history":history,"excluded":excluded,"limit":10,"expected":expected,"length":length
            }));
        }
    }
    fs::write(output.join("cases.json"), serde_json::to_vec(&fixtures)?)?;
    Ok(())
}
