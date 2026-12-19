use recommender_engine::{Pctm, PctmError};

fn main() -> Result<(), PctmError> {
    let model = Pctm::fit(&[["A", "B"], ["A", "C"]])?;
    for item in model.recommend(&["A"])? {
        println!("{}\t{}", item.id, item.score);
    }
    Ok(())
}
