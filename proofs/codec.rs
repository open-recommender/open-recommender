#[path = "../engine/src/bounds.rs"]
mod bounds;
#[path = "../engine/src/pctm/budget.rs"]
mod budget;
#[path = "../engine/src/prior.rs"]
mod prior;
type Edges = Vec<(u32, f32)>;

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

#[kani::proof]
#[kani::unwind(10)]
fn snapshot_edges() {
    let size: usize = kani::any();
    let i: u32 = kani::any();
    let j: u32 = kani::any();
    let a: u32 = kani::any();
    let b: u32 = kani::any();
    let mut bytes = [0_u8; 21];
    bytes[0] = 2;
    bytes[4..12].copy_from_slice(&codec::encode_edge(i, f32::from_bits(a)));
    bytes[12..20].copy_from_slice(&codec::encode_edge(j, f32::from_bits(b)));
    assert_eq!(&bytes[4..8], &i.to_le_bytes());
    assert_eq!(&bytes[8..12], &a.to_le_bytes());
    assert_eq!(&bytes[12..16], &j.to_le_bytes());
    assert_eq!(&bytes[16..20], &b.to_le_bytes());
    let mut reader = codec::Reader(&bytes);
    let result = codec::read_row(&mut reader, size, 0);
    let positive = |bits: u32| bits > 0 && bits < 0x7f80_0000;
    assert_eq!(
        result.is_ok(),
        i < j && (j as usize) < size && positive(a) && positive(b)
    );
    if let Ok(row) = result {
        assert_eq!(row.len(), 2);
        assert_eq!(row[0].0, i);
        assert_eq!(row[0].1.to_bits(), a);
        assert_eq!(row[1].0, j);
        assert_eq!(row[1].1.to_bits(), b);
        assert_eq!(reader.0.len(), 1);
    }
}
