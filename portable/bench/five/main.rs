use recommender_engine::Pctm;
use std::{fs, time::Instant};

fn main() {
    let model = Pctm::deserialize(&fs::read("model.pctm").unwrap()).unwrap();
    let input = fs::read_to_string("queries").unwrap();
    for line in input.lines() {
        let history: Vec<_> = line.split_whitespace().collect();
        let start = Instant::now();
        let items = model.recommend_with(&history, &["1", "2"], 10).unwrap();
        let ns = start.elapsed().as_nanos();
        print!("{ns}");
        for item in items {
            print!(" {} {}", item.id, item.score.to_bits());
        }
        println!();
    }
}
