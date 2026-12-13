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
    let items = model.recommend(&["A"], &[], 2)?;
    assert_eq!(
        items.iter().map(|item| item.id).collect::<Vec<_>>(),
        ["C", "B"]
    );
    assert_eq!(items[0].score.to_bits(), items[1].score.to_bits());
    let items = model.recommend(&["A", "unknown"], &["C"], 50)?;
    assert_eq!(items.iter().map(|item| item.id).collect::<Vec<_>>(), ["B"]);
    assert_eq!(model.recommend(&["A", "B"], &["C"], 2)?, []);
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
        model.recommend(&[""], &[], 1),
        Err(PctmError::InvalidItemId)
    );
    assert_eq!(
        model.recommend(&[], &[&invalid], 1),
        Err(PctmError::InvalidItemId)
    );
    assert_eq!(model.recommend(&[], &[], 0), Err(PctmError::InvalidLimit));
    assert_eq!(model.recommend(&[], &[], 51), Err(PctmError::InvalidLimit));
    assert_eq!(model.recommend(&[], &[], 1)?[0].id, "A");
    Ok(())
}
