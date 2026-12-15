#[path = "../engine/src/pctm/codec.rs"]
mod codec;

#[kani::proof]
#[kani::unwind(10)]
fn word_round_trip() {
    let n: usize = kani::any();
    let mut bytes = Vec::with_capacity(5);
    let result = codec::append_u32(&mut bytes, n);
    if n > u32::MAX as usize {
        assert!(result.is_err());
        assert!(bytes.is_empty());
        return;
    }
    assert!(result.is_ok());
    assert_eq!(bytes.len(), 4);
    assert_eq!(bytes[0], n as u8);
    assert_eq!(bytes[1], (n >> 8) as u8);
    assert_eq!(bytes[2], (n >> 16) as u8);
    assert_eq!(bytes[3], (n >> 24) as u8);
    bytes.push(42);
    let mut reader = codec::Reader(&bytes);
    assert_eq!(reader.count(), Ok(n));
    assert_eq!(reader.0.len(), 1);
    assert_eq!(reader.0[0], 42);
}

#[kani::proof]
fn truncated_word() {
    let bytes: [u8; 3] = kani::any();
    let len: usize = kani::any();
    kani::assume(len <= bytes.len());
    let mut reader = codec::Reader(&bytes[..len]);
    assert!(reader.count().is_err());
    assert_eq!(reader.0.len(), len);
    assert_eq!(reader.0.as_ptr(), bytes.as_ptr());
}
