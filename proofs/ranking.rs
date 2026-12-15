// Exercise the production selection loop on a symbolic score-ordered stream.
// The caller's membership query is instantiated with two symbolic exclusions.
#[path = "../engine/src/eligibility.rs"]
mod eligibility;
#[path = "../engine/src/selection.rs"]
mod selection;

#[kani::proof]
#[kani::unwind(6)]
fn ranking_contract() {
    let candidates: [u16; 4] = kani::any();
    let excluded: [u16; 2] = kani::any();
    let limit: usize = kani::any();
    let len: usize = kani::any();
    kani::assume(len <= candidates.len());
    let mut buffer = [0u16; 4];
    let result = selection::select(
        candidates[..len].iter().copied(),
        &mut buffer[..limit.min(4)],
        |id| excluded[0] == id || excluded[1] == id,
    );

    // Compute each item's unique rank from the input prefix, independently
    // of the output. Exact prefix equality implies eligibility and uniqueness.
    let mut eligible = 0;
    for i in 0..len {
        let id = candidates[i];
        let mut first = true;
        for j in 0..i {
            first &= id != candidates[j];
        }
        if first && id != excluded[0] && id != excluded[1] {
            if eligible < limit {
                assert_eq!(result[eligible], id);
            }
            eligible += 1;
        }
    }
    assert_eq!(result.len(), limit.min(eligible));
}
