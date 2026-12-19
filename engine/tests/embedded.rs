use recommender_engine::{Pctm, PctmError, Profile};

#[test]
fn reusable_model_filters_history_and_exclusions() -> Result<(), PctmError> {
    let model = {
        let histories = vec![
            vec!["A".to_owned(), "B".to_owned()],
            vec!["A".to_owned(), "C".to_owned()],
        ];
        Pctm::fit_histories(Profile::Ml1m, &histories)?
    };
    let items = model.recommend_with(&["A"], &[], 2)?;
    assert_eq!(
        items.iter().map(|item| item.id).collect::<Vec<_>>(),
        ["C", "B"]
    );
    assert_eq!(items[0].score.to_bits(), items[1].score.to_bits());
    let items = model.recommend_with(&["A", "unknown"], &["C"], 50)?;
    assert_eq!(items.iter().map(|item| item.id).collect::<Vec<_>>(), ["B"]);
    assert_eq!(model.recommend_with(&["A", "B"], &["C"], 2)?, []);
    Ok(())
}

#[test]
fn validates_ids_and_limits() -> Result<(), PctmError> {
    let invalid = "é".repeat(65);
    assert!(matches!(
        Pctm::fit_histories(Profile::Ml1m, &[["A", &invalid]]),
        Err(PctmError::InvalidItemId)
    ));
    let model = Pctm::fit_histories(Profile::Ml1m, &[["A"]])?;
    assert_eq!(
        model.recommend_with(&[""], &[], 1),
        Err(PctmError::InvalidItemId)
    );
    assert_eq!(
        model.recommend_with(&[], &[&invalid], 1),
        Err(PctmError::InvalidItemId)
    );
    assert_eq!(
        model.recommend_with(&[], &[], 0),
        Err(PctmError::InvalidLimit)
    );
    assert_eq!(
        model.recommend_with(&[], &[], 51),
        Err(PctmError::InvalidLimit)
    );
    assert_eq!(model.recommend_with(&[], &[], 1)?[0].id, "A");
    Ok(())
}

#[test]
fn defaults_equal_explicit_profile_and_top_ten() -> Result<(), PctmError> {
    let histories = [["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L"]];
    let default = Pctm::fit(&histories)?;
    let explicit = Pctm::fit_histories(Profile::Ml1m, &histories)?;
    for history in [&["A"][..], &[], &["unknown"], &["A", "B", "C"]] {
        let result = default.recommend(history)?;
        assert_eq!(result, explicit.recommend_with(history, &[], 10)?);
        assert!(result.len() <= 10);
    }
    assert_eq!(default.recommend(&["A"])?.len(), 10);
    Ok(())
}
