//! Produce a native snapshot and expected HTTP results from MovieLens 1M.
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
    for line in ratings.lines() {
        let fields: Vec<_> = line.split("::").collect();
        users
            .entry(fields[0].parse()?)
            .or_default()
            .push((fields[3].parse()?, fields[1]));
        events += 1;
    }
    assert_eq!(events, 1_000_209);
    let histories: Vec<Vec<_>> = users
        .values_mut()
        .map(|events| {
            events.sort_by_key(|(time, _)| *time);
            events.iter().map(|(_, item)| *item).collect()
        })
        .collect();
    let model = Pctm::fit_histories(Profile::Ml1m, &histories)?;
    fs::write(output.join("model.pctm"), model.serialize()?)?;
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
