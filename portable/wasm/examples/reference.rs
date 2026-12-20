//! Produce the MovieLens 1M fixture or measure a MovieLens 25M in-memory model.
use std::{collections::BTreeMap, env, fs, path::Path, time::Instant};

use recommender_engine::{Pctm, Profile};
use serde_json::json;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let arguments: Vec<_> = env::args().collect();
    if arguments[1] == "restore" {
        let dir = Path::new(&arguments[2]);
        let (cases, expected): (Vec<Vec<String>>, Vec<Ranking>) =
            serde_json::from_slice(&fs::read(dir.join("validation.json"))?)?;
        let start = Instant::now();
        let restored = Pctm::load(dir.join("model.pctm"))?;
        eprintln!("restore_ms={}", start.elapsed().as_millis());
        assert!(measure(&restored, &cases, "file")? == expected);
        return Ok(());
    }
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
    let mut histories: Vec<Vec<_>> = users
        .values_mut()
        .map(|events| {
            events.sort_by_key(|(time, _)| *time);
            events.iter().map(|(_, item)| *item).collect()
        })
        .collect();
    // Duplicate the catalogue under distinct IDs for the large-file stress test.
    let mut aliases = BTreeMap::new();
    if arguments.get(3).is_some_and(|arg| arg == "double") {
        for &id in histories.iter().flatten() {
            aliases.entry(id).or_insert_with(|| format!("copy-{id}"));
        }
        let copies: Vec<Vec<_>> = histories
            .iter()
            .map(|h| h.iter().map(|id| aliases[id].as_str()).collect())
            .collect();
        histories.extend(copies);
    }
    let start = std::time::Instant::now();
    let model = Pctm::fit_histories(Profile::Ml1m, &histories)?;
    eprintln!(
        "users={} fit_ms={}",
        histories.len(),
        start.elapsed().as_millis()
    );
    drop(users);
    if csv {
        let mut cases = Vec::new();
        for length in [1, 20, 200] {
            let eligible: Vec<_> = histories.iter().filter(|h| h.len() >= length).collect();
            for i in 0..1100 {
                let items = eligible[i * eligible.len() / 1100];
                cases.push(
                    items[items.len() - length..]
                        .iter()
                        .map(|s| s.to_string())
                        .collect::<Vec<_>>(),
                );
            }
        }
        drop(histories);
        drop(ratings);
        let expected = measure(&model, &cases, "trained")?;
        fs::write(
            output.join("validation.json"),
            serde_json::to_vec(&(&cases, &expected))?,
        )?;
        let path = output.join("model.pctm");
        let start = Instant::now();
        model.save(&path)?;
        eprintln!("save_ms={}", start.elapsed().as_millis());
        let start = Instant::now();
        let bytes = model.serialize()?;
        eprintln!(
            "serialize_ms={} bytes={}",
            start.elapsed().as_millis(),
            bytes.len()
        );
        drop(model);
        let start = Instant::now();
        let restored = Pctm::deserialize(&bytes)?;
        eprintln!("deserialize_ms={}", start.elapsed().as_millis());
        assert!(measure(&restored, &cases, "bytes")? == expected);
        drop(restored);
        drop(bytes);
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

type Ranking = Vec<(String, u32)>;

fn measure(
    model: &Pctm,
    cases: &[Vec<String>],
    label: &str,
) -> Result<Vec<Ranking>, Box<dyn std::error::Error>> {
    assert_eq!(cases.len(), 3300);
    let mut rankings = Vec::new();
    for batch in cases.as_chunks::<1100>().0 {
        let mut times = Vec::new();
        for (i, history) in batch.iter().enumerate() {
            let history: Vec<_> = history.iter().map(String::as_str).collect();
            let start = Instant::now();
            let result = model.recommend_with(&history, &["1", "2"], 10)?;
            let ns = start.elapsed().as_nanos();
            assert_eq!(result.len(), 10);
            if i >= 100 {
                times.push(ns);
            }
            rankings.push(
                result
                    .into_iter()
                    .map(|item| (item.id.to_owned(), item.score.to_bits()))
                    .collect(),
            );
        }
        times.sort_unstable();
        eprintln!(
            "{label} length={} p50_ns={} p95_ns={} p99_ns={}",
            batch[0].len(),
            times[499],
            times[949],
            times[989]
        );
    }
    Ok(rankings)
}
