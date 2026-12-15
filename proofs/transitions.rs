#[path = "../engine/src/storage.rs"]
mod storage;
#[path = "../engine/src/transitions.rs"]
mod transitions;

#[kani::proof]
fn successor_window() {
    let history: [usize; 22] = kani::any();
    let len: usize = kani::any();
    let pos: usize = kani::any();
    let width: usize = kani::any();
    kani::assume(pos < len && len <= history.len() && width <= transitions::WINDOW);
    let result = transitions::successors(&history[..len], pos, width);
    let d: usize = kani::any();
    kani::assume(d <= history.len());
    let in_range = d < width && pos + d + 1 < len;
    assert_eq!(d < result.len(), in_range);
    if in_range {
        assert_eq!(result[d], history[pos + d + 1]);
    }
}

#[kani::proof]
fn repeat_support() {
    let mut pair = transitions::Evidence::default();
    let a: usize = kani::any();
    let b: usize = kani::any();
    let i: usize = kani::any();
    let j: usize = kani::any();
    let k: usize = kani::any();
    kani::assume(i < transitions::WINDOW && j < transitions::WINDOW && k < transitions::WINDOW);
    pair.add(a, i, false);
    pair.add(a, i, false);
    pair.add(b, j, false);
    assert_eq!(pair.support, if a == b { 1 } else { 2 });
    let expected = (if k == i { 2.0 } else { 0.0 }) + (if k == j { 1.0 } else { 0.0 });
    assert_eq!(pair.contributions[k], expected);
}

#[kani::proof]
fn storage_target() {
    let old: Option<usize> = kani::any();
    let source: usize = kani::any();
    let bits: u64 = kani::any();
    let score = f64::from_bits(bits);
    let mut stamp = old;
    let accepted = storage::claim_target(&mut stamp, source, score);
    // Independent binary64 range: positive subnormals through the largest finite number.
    let positive = (1..0x7ff0_0000_0000_0000).contains(&bits);
    assert_eq!(accepted, positive && old != Some(source));
    assert_eq!(stamp, if accepted { Some(source) } else { old });
    if accepted {
        assert!(!storage::claim_target(&mut stamp, source, 1.0));
    }
}
