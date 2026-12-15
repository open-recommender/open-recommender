//! Compare production selection and distance buckets with the Lean references.
#[path = "../engine/src/eligibility.rs"]
mod eligibility;
#[path = "../engine/src/selection.rs"]
mod selection;
#[path = "../engine/src/transitions.rs"]
mod transitions;

fn main() {
    for size in 0..=5 {
        for code in 0..3_usize.pow(size) {
            let xs: Vec<_> = (0..size).map(|i| code / 3_usize.pow(i) % 3).collect();
            for mask in 0..8 {
                for k in 0..5 {
                    let mut output = [0; 4];
                    let ids = selection::select(xs.iter().copied(), &mut output[..k], |id| {
                        mask & (1 << id) != 0
                    });
                    println!("{ids:?}");
                }
            }
            for src in 0..3 {
                let mut evidence =
                    std::array::from_fn::<_, 3, _>(|_| transitions::Evidence::default());
                for (pos, &id) in xs.iter().enumerate() {
                    if id == src {
                        for (offset, &dst) in
                            transitions::successors(&xs, pos, 4).iter().enumerate()
                        {
                            evidence[dst].add(0, offset, false);
                        }
                    }
                }
                for pair in evidence {
                    for count in &pair.contributions[..4] {
                        println!("{count}");
                    }
                }
            }
        }
    }
}
