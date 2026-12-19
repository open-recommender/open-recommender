//! Read a Node snapshot and export an independently trained Rust model.
use recommender_engine::{Pctm, Profile};
use std::{env, fs, path::PathBuf};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = PathBuf::from(env::args_os().nth(1).ok_or("expected snapshot directory")?);
    let model = Pctm::fit_histories(Profile::Ml1m, &[["A", "B"], ["A", "C"]])?;
    let bytes = fs::read(dir.join("node.pctm"))?;
    let restored = Pctm::deserialize(&bytes)?;
    assert_eq!(
        model.recommend_with(&["A"], &[], 2)?,
        restored.recommend_with(&["A"], &[], 2)?
    );
    let native = model.serialize()?;
    assert_eq!(native, bytes);
    fs::write(dir.join("rust.pctm"), native)?;
    Ok(())
}
