#![cfg(feature = "adapters")]

use recommender_engine::{Pctm, Profile};
use serde_json::{Value, json};

#[test]
fn official_rankings_and_seen_filters() -> Result<(), String> {
    let fixture: Value = serde_json::from_str(include_str!("../../benchmarks/pctm-fixture.json"))
        .map_err(|e| e.to_string())?;
    let histories: Vec<Vec<String>> =
        serde_json::from_value(fixture["histories"].clone()).map_err(|e| e.to_string())?;
    let history: Vec<_> = histories[0].iter().map(String::as_str).collect();
    for (profile, typed_profile) in [
        ("beauty", Profile::Beauty),
        ("sports", Profile::Sports),
        ("toys", Profile::Toys),
        ("ml1m", Profile::Ml1m),
        ("ml20m", Profile::Ml20m),
    ] {
        let typed = Pctm::fit_histories(typed_profile, &histories).map_err(|e| e.to_string())?;
        let typed_items = typed
            .recommend_with(&history, &[], 10)
            .map_err(|e| e.to_string())?;
        let data = json!({"profile":profile, "histories":fixture["histories"]});
        let model = Pctm::fit_json(&data.to_string())?;
        let mut query = json!({"history": fixture["histories"][0], "limit":10});
        let expected = &fixture["expected"][profile];
        assert_eq!(
            model.rank(&query.to_string())?,
            expected.to_string(),
            "{profile}"
        );
        query["withScores"] = json!(true);
        let ranked: Vec<(String, f32)> =
            serde_json::from_str(&model.rank(&query.to_string())?).map_err(|e| e.to_string())?;
        let scores: Vec<f32> = serde_json::from_value(fixture["scores"][profile].clone())
            .map_err(|e| e.to_string())?;
        assert_eq!(ranked.len(), 10);
        assert_eq!(ranked.len(), scores.len());
        assert_eq!(typed_items.len(), ranked.len());
        for (i, (id, score)) in ranked.iter().enumerate() {
            assert_eq!(id, &expected[i]);
            assert_eq!(typed_items[i].id, id);
            assert_eq!(typed_items[i].score.to_bits(), score.to_bits());
            assert_eq!(
                score.to_bits(),
                scores[i].to_bits(),
                "{profile} rank {}",
                i + 1
            );
        }
        query["withScores"] = json!(false);
        query["excluded"] = json!([expected[0]]);
        query["limit"] = json!(1);
        assert_eq!(
            model.rank(&query.to_string())?,
            json!([expected[1]]).to_string()
        );
        query["limit"] = json!(0);
        assert!(model.rank(&query.to_string()).is_err());
    }
    Ok(())
}

#[test]
fn rejects_unrecognized_profiles() {
    assert!(Pctm::fit_json(r#"{"profile":"unknown","histories":[]}"#).is_err());
}
