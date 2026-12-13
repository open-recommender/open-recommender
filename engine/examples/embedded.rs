use recommender_engine::{Pctm, PctmError, Profile};

fn main() -> Result<(), PctmError> {
    let model = Pctm::fit_histories(Profile::Ml1m, &[["A", "B"], ["A", "C"]])?;
    for item in model.recommend(&["A"], &[], 2)? {
        println!("{}\t{}", item.id, item.score);
    }
    Ok(())
}
