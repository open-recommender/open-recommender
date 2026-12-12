// Bounded contract model. The input contains four candidates in score order.
#[kani::proof]
#[kani::unwind(6)]
fn ranking_contract() {
    let candidates: [u8; 4] = kani::any();
    let watched: u8 = kani::any();
    let limit: u8 = kani::any();
    let mut result = [0u8; 4];
    let mut count = 0;

    for id in candidates {
        if count == usize::from(limit) {
            break;
        }
        if id != watched && !result[..count].contains(&id) {
            result[count] = id;
            count += 1;
        }
    }

    assert!(count <= usize::from(limit));
    for i in 0..count {
        assert_ne!(result[i], watched);
        assert!(!result[..i].contains(&result[i]));
    }
    // Each eligible candidate must be returned unless the limit was reached.
    for id in candidates {
        assert!(id == watched || result[..count].contains(&id) || count == usize::from(limit));
    }
    if limit > 0 && candidates[0] != watched {
        assert_eq!(result[0], candidates[0]);
    }
}
