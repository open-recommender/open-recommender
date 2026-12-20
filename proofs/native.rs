const MAX_BYTES: usize = 64 * 1024 * 1024;
#[path = "../portable/wasm/src/native_contract.rs"]
mod contract;

#[kani::proof]
fn native_contract() {
    let op: u32 = kani::any();
    let len: usize = kani::any();
    let failed: bool = kani::any();
    assert_eq!(
        contract::valid_input(op, len),
        matches!(op, 1 | 2 | 3 | 4) && len <= 67_108_864
    );
    kani::assume(len <= MAX_BYTES);
    let code = contract::status(len, failed);
    assert_eq!(code < 0, failed);
    assert_eq!((if code < 0 { !code } else { code }) as usize, len);
}
