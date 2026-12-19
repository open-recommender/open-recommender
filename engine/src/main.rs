use std::{
    env,
    io::{self, BufRead},
};

fn main() -> Result<(), String> {
    let mut lines = io::stdin().lock().lines();
    let process = match env::args().nth(1).as_deref() {
        Some("pctm") => {
            let first = lines
                .next()
                .ok_or("missing training histories")?
                .map_err(|error| error.to_string())?;
            let model = recommender_engine::Pctm::fit_json(&first)?;
            for query in lines {
                println!(
                    "{}",
                    model.rank(&query.map_err(|error| error.to_string())?)?
                );
            }
            return Ok(());
        }
        Some("train") => recommender_engine::train,
        Some("rank") => recommender_engine::rank,
        _ => return Err("usage: recommender-engine train|rank|pctm < requests.jsonl".to_owned()),
    };
    for line in lines {
        println!("{}", process(&line.map_err(|error| error.to_string())?)?);
    }
    Ok(())
}
