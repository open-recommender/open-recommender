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

// Count all eligible candidates ahead of each ID independently of insertion order.
#[kani::proof]
#[kani::unwind(6)]
fn dense_top() {
    let bits: [u32; 4] = kani::any();
    let blocked: [bool; 4] = kani::any();
    let len: usize = kani::any();
    let k: usize = kani::any();
    kani::assume(len <= 4 && k <= 4);
    let scores = bits.map(f32::from_bits);
    let mut buffer = [0; 4];
    let actual = order::top(&scores[..len], &blocked[..len], &mut buffer[..k]);
    let mut eligible = 0;
    for i in 0..len {
        if !blocked[i] {
            eligible += 1;
            let mut ahead = 0;
            for j in 0..len {
                if !blocked[j] && (key(bits[j]) > key(bits[i]) || (bits[j] == bits[i] && j < i)) {
                    ahead += 1;
                }
            }
            if ahead < k {
                assert_eq!(actual[ahead], i);
            }
        }
    }
    assert_eq!(actual.len(), k.min(eligible));
}
