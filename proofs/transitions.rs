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
