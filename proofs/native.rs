#[path = "../portable/wasm/src/native_contract.rs"]
mod contract;

#[kani::proof]
fn native_contract() {
    let op: u32 = kani::any();
    let len: usize = kani::any();
    let failed: bool = kani::any();
    assert_eq!(
        contract::valid_input(op, len),
        matches!(op, 1 | 2 | 3 | 4 | 5) && (len <= 67_108_864 || (op == 2 && len <= 536_870_912))
    );
    assert_eq!(
        contract::valid_output(op, len),
        len <= 67_108_864 || (op == 3 && len <= 536_870_912)
    );
    kani::assume(len <= 536_870_912);
    let code = contract::status(len, failed);
    assert_eq!(code < 0, failed);
    assert_eq!((if code < 0 { !code } else { code }) as usize, len);
}

#[kani::proof]
fn native_prefix() {
    let bytes: [u8; 16] = kani::any();
    let len: usize = kani::any();
    kani::assume(len <= bytes.len());
    let count: usize = kani::any();
    let mut input = &bytes[..len];
    if let Some(prefix) = contract::take(&mut input, count) {
        assert!(count <= len);
        assert_eq!(prefix.len(), count);
        assert_eq!(input.len(), len - count);
        assert_eq!(prefix.as_ptr(), bytes.as_ptr());
        assert_eq!(input.as_ptr(), bytes[count..].as_ptr());
    } else {
        assert!(count > len);
        assert_eq!(input.len(), len);
        assert_eq!(input.as_ptr(), bytes.as_ptr());
    }
}
