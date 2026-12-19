#![cfg(feature = "adapters")]

use recommender_engine::{rank, train};
use serde_json::{Value, json};

type Check<T = ()> = Result<T, String>;

fn parsed(response: Check<String>) -> Check<Value> {
    serde_json::from_str(&response?).map_err(|error| error.to_string())
}

fn request() -> Value {
    json!({"history": [], "rows": [], "popular": [], "seed": [], "excluded": [], "limit": 10})
}

fn neighbors<'a>(model: &'a Value, source: &str) -> Check<&'a [Value]> {
    model["rows"]
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row[0] == source))
        .and_then(|row| row[1].as_array())
        .map(Vec::as_slice)
        .ok_or_else(|| format!("missing row {source}"))
}

#[test]
fn rank_immediately_respects_new_watches_even_without_retraining() -> Check {
    let model = train(
        r#"{"histories":[["A","B"],["A","B"],["A","C"],["B","D"]],"minSupport":1,"width":100}"#,
    );
    let mut input = request();
    input["rows"] = parsed(model)?["rows"].take();
    input["history"] = json!(["A"]);
    assert_eq!(
        parsed(rank(&input.to_string()))?,
        json!({"items":["B","C"],"strategy":"personalized"})
    );
    input["history"] = json!(["A", "B"]);
    assert_eq!(
        parsed(rank(&input.to_string()))?["items"],
        json!(["D", "C"])
    );
    Ok(())
}

#[test]
fn transition_weights_use_distance_and_never_cross_users() -> Check {
    let model = parsed(train(
        r#"{"histories":[["A","B","C"],["lonely"]],"minSupport":1,"width":0}"#,
    ))?;
    let row = neighbors(&model, "A")?;
    assert_eq!(row.len(), 2);
    assert_eq!(row[0][0], "B");
    assert_eq!(row[1][0], "C");
    let score = row[1][1].as_f64().ok_or("score missing")?;
    assert!((score - (0.5_f64 * 4.0 / 150.0).ln_1p()).abs() < 1e-14);
    assert_eq!(neighbors(&model, "C")?, &[] as &[Value]);
    assert_eq!(neighbors(&model, "lonely")?, &[] as &[Value]);
    Ok(())
}

#[test]
fn support_counts_people_and_applies_after_top_width() -> Check {
    let mut settings = json!({"histories":[["A","B","A","B","A","B"],["A","C"],["A","C"]],"minSupport":2,"width":1});
    let model = parsed(train(&settings.to_string()))?;
    assert_eq!(neighbors(&model, "A")?, &[] as &[Value]);
    settings["width"] = json!(0);
    let full = parsed(train(&settings.to_string()))?;
    let row = neighbors(&full, "A")?;
    assert_eq!(row.len(), 1);
    assert_eq!(row[0][0], "C");
    Ok(())
}

#[test]
fn fallback_order_and_strategy_follow_first_eligible_result() -> Check {
    let mut input = request();
    input["seed"] = json!(["seed", "special", "special"]);
    input["popular"] = json!(["seen", "blocked", "x", "x", "seed"]);
    input["excluded"] = json!(["blocked"]);
    input["history"] = json!(["seen"]);
    input["rows"] = json!([["seen", [["seen", 1.0], ["blocked", 0.8]]]]);
    assert_eq!(
        parsed(rank(&input.to_string()))?,
        json!({"items":["x","seed","special"],"strategy":"popular"})
    );
    input["history"] = json!(["seen", "seed", "x"]);
    assert_eq!(
        parsed(rank(&input.to_string()))?,
        json!({"items":["special"],"strategy":"seed"})
    );
    input["seed"] = json!([]);
    assert_eq!(
        parsed(rank(&input.to_string()))?,
        json!({"items":[],"strategy":"empty"})
    );
    Ok(())
}

#[test]
fn repeated_views_accumulate_and_old_items_still_stay_excluded() -> Check {
    let mut input = request();
    input["rows"] = json!([
        ["old", [["unused", 999]]],
        ["A", [["winning", 1]]],
        ["B", [["second", 2]]]
    ]);
    let mut history = vec!["old"];
    history.extend(["A"; 18]);
    history.extend(["B", "A"]);
    input["history"] = json!(history);
    input["popular"] = json!(["old", "A", "B", "second", "extra"]);
    assert_eq!(
        parsed(rank(&input.to_string()))?["items"],
        json!(["winning", "second", "extra"])
    );
    Ok(())
}

#[test]
fn ties_use_sha256_and_do_not_depend_on_input_order() -> Check {
    let mut input = request();
    input["history"] = json!(["시청"]);
    input["limit"] = json!(1);
    for candidates in [
        json!([["B", 2.0], ["D", 2.0]]),
        json!([["D", 2.0], ["B", 2.0]]),
    ] {
        input["rows"] = json!([["시청", candidates]]);
        assert_eq!(parsed(rank(&input.to_string()))?["items"], json!(["D"]));
    }
    Ok(())
}

#[test]
fn bad_inputs_cannot_leak_into_fallback() {
    let mut input = request();
    input["seed"] = json!(["ok"]);
    for limit in [json!(0), json!(51), json!(-1), json!(2.2)] {
        input["limit"] = limit;
        assert!(rank(&input.to_string()).is_err());
    }
    input["limit"] = json!(10);
    for rows in [
        json!([["A", []], ["A", []]]),
        json!([["A", [["B", 1.0], ["B", 2.0]]]]),
        json!([["A", [["B", -1]]]]),
        json!([["A", [["B", 0]]]]),
        json!([["A", [["", 2.0]]]]),
        json!([["시".repeat(43), []]]),
    ] {
        input["rows"] = rows;
        assert!(rank(&input.to_string()).is_err());
    }
    input["rows"] = json!([["A", [["B", 999]]]]);
    assert!(rank(&input.to_string().replace("999", "1e999")).is_err());
    assert!(train(r#"{"histories":[[""]],"minSupport":1,"width":100}"#).is_err());
    assert!(train(r#"{"histories":[],"minSupport":0,"width":100}"#).is_err());
}

#[test]
fn frequencies_follow_rows_and_count_every_occurrence() -> Check {
    for profile in ["ml1m", "ml20m", "beauty", "sports", "toys"] {
        let input = json!({
            "profile":profile, "width":0, "minSupport":1,
            "histories":[["한", "β", "한"], [], ["β", "한"], ["solo"]]
        });
        let model = parsed(train(&input.to_string()))?;
        let rows = model["rows"].as_array().ok_or("missing rows")?;
        let counts = model["frequencies"].as_array().ok_or("missing counts")?;
        assert_eq!(rows.len(), counts.len());
        let mut expected = json!({"한":3,"β":2,"solo":1});
        for (row, n) in rows.iter().zip(counts) {
            let key = row[0].as_str().ok_or("missing id")?;
            assert_eq!(expected[key].take(), *n);
        }
        assert_eq!(expected, json!({"한":null,"β":null,"solo":null}));
    }
    Ok(())
}

#[test]
fn profile_preserves_all_transitions() {
    for profile in [None, Some("ml1m")] {
        for width in [0, 1] {
            for support in [1, 2] {
                let input = json!({"histories":[["A","B"]],"profile":profile,"width":width,"minSupport":support});
                let allowed = profile.is_none() || (width, support) == (0, 1);
                assert_eq!(train(&input.to_string()).is_ok(), allowed);
            }
        }
    }
}

/// Every three-event training sequence over three IDs, with a singleton
/// history for each ID so the catalog is fixed even when an ID never occurs.
#[test]
#[ignore = "finite cross-adapter verification runs in release CI"]
fn finite_pipeline() -> Check {
    use recommender_engine::Pctm;
    const IDS: [&str; 3] = ["a", "b", "c"];
    let mut queries = vec![vec![]];
    for a in IDS {
        queries.push(vec![a]);
        for b in IDS {
            queries.push(vec![a, b]);
        }
    }
    let mut cases = 0;
    for profile in ["ml1m", "ml20m", "beauty", "sports", "toys"] {
        for code in 0..27 {
            let sequence = [IDS[code / 9], IDS[code / 3 % 3], IDS[code % 3]];
            let histories = json!([["a"], ["b"], ["c"], sequence]);
            let fit = json!({ "histories": histories, "profile": profile });
            let model = Pctm::fit_json(&fit.to_string())?;
            let bytes = model.serialize()?;
            let restored = Pctm::deserialize(&bytes)?;
            assert_eq!(restored.serialize()?, bytes);
            let mut input = fit;
            input["width"] = json!(0);
            input["minSupport"] = json!(1);
            let trained = parsed(train(&input.to_string()))?;
            let catalog = IDS.map(|id| (id, 1 + sequence.iter().filter(|&&x| x == id).count()));
            let mut req = request();
            req["rows"] = trained["rows"].clone();
            req["pctm"] = json!({"profile":profile,"catalog":catalog});
            for history in &queries {
                for mask in 0..8 {
                    let excluded: Vec<_> = (0..3)
                        .filter(|i| mask & (1 << i) != 0)
                        .map(|i| IDS[i])
                        .collect();
                    let eligible: Vec<_> = IDS
                        .into_iter()
                        .filter(|id| !history.contains(id) && !excluded.contains(id))
                        .collect();
                    for limit in 1..=3 {
                        let query = json!({"history":history,"excluded":excluded,"limit":limit,"withScores":true});
                        let scores = model.rank(&query.to_string())?;
                        assert_eq!(scores, restored.rank(&query.to_string())?);
                        let items = restored
                            .recommend_with(history, &excluded, limit)
                            .map_err(|e| e.to_string())?;
                        let ids: Vec<_> = items.iter().map(|item| item.id).collect();
                        assert_eq!(ids.len(), limit.min(eligible.len()));
                        for (i, item) in items.iter().enumerate() {
                            assert!(eligible.contains(&item.id) && !ids[..i].contains(&item.id));
                            assert!(item.score.is_finite());
                        }
                        assert!(items.windows(2).all(|pair| pair[0].score >= pair[1].score));
                        req["history"] = json!(history);
                        req["excluded"] = json!(excluded);
                        req["limit"] = json!(limit);
                        assert_eq!(parsed(rank(&req.to_string()))?["items"], json!(ids));
                        cases += 1;
                    }
                }
            }
        }
    }
    assert_eq!(cases, 42_120);
    Ok(())
}
