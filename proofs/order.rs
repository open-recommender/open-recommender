#[path = "../engine/src/pctm/order.rs"]
mod order;

// Sign-magnitude to monotonically increasing integer, preserving signed zero.
fn key(bits: u32) -> u32 {
    if bits < 0x8000_0000 {
        bits + 0x8000_0000
    } else {
        !bits
    }
}

#[kani::proof]
fn score_order() {
    let a: usize = kani::any();
    let b: usize = kani::any();
    let x: u32 = kani::any();
    let y: u32 = kani::any();
    let left = f32::from_bits(x);
    let right = f32::from_bits(y);
    kani::assume(left.is_finite() && right.is_finite());
    let actual = order::compare(a, left, b, right);
    assert_eq!(actual.is_lt(), key(x) > key(y) || (x == y && a < b));
    assert_eq!(actual.is_eq(), x == y && a == b);
}
