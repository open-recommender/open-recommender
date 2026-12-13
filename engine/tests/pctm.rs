use recommender_engine::Pctm;
use serde_json::{Value, json};

#[test]
fn official_rankings_and_seen_filters() -> Result<(), String> {
    let fixture: Value = serde_json::from_str(include_str!("../../benchmarks/pctm-fixture.json"))
        .map_err(|e| e.to_string())?;
    for profile in ["beauty", "sports", "toys", "ml1m", "ml20m"] {
        let data = json!({"profile":profile, "histories":fixture["histories"]});
        let model = Pctm::fit(&data.to_string())?;
        let mut query = json!({"history": fixture["histories"][0], "limit":10});
        let expected = &fixture["expected"][profile];
        assert_eq!(
            model.rank(&query.to_string())?,
            expected.to_string(),
            "{profile}"
        );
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
    assert!(Pctm::fit(r#"{"profile":"unknown","histories":[]}"#).is_err());
}
