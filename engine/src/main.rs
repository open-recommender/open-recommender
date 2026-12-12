use std::{
    env,
    io::{self, BufRead},
};

fn main() -> Result<(), String> {
    let process = match env::args().nth(1).as_deref() {
        Some("train") => recommender_engine::train,
        Some("rank") => recommender_engine::rank,
        _ => return Err("usage: recommender-engine train|rank < requests.jsonl".to_owned()),
    };
    for line in io::stdin().lock().lines() {
        println!("{}", process(&line.map_err(|error| error.to_string())?)?);
    }
    Ok(())
}
