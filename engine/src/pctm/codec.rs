//! Little-endian fields shared by the v1 snapshot writer and reader.
// Standalone Kani harnesses compile without the Rust 2021 prelude.
use std::convert::{TryFrom, TryInto};

#[cfg(not(target_arch = "wasm32"))]
pub(super) const MAX_SIZE_ERROR: &str = "PCTM snapshot exceeds platform or v1 format limits";
#[cfg(target_arch = "wasm32")]
pub(super) const MAX_SIZE_ERROR: &str = "PCTM snapshot exceeds 512 MiB";

pub(super) fn append_u32(bytes: &mut Vec<u8>, value: usize) -> Result<(), &'static str> {
    let value = u32::try_from(value).map_err(|_| MAX_SIZE_ERROR)?;
    bytes.extend(value.to_le_bytes());
    Ok(())
}

/// Binary database rows and portable snapshots share the exact same edge bytes.
pub(crate) fn encode_edge(index: u32, evidence: f32) -> [u8; 8] {
    let mut bytes = [0; 8];
    bytes[..4].copy_from_slice(&index.to_le_bytes());
    bytes[4..].copy_from_slice(&evidence.to_le_bytes());
    bytes
}

pub(super) struct Reader<'a>(pub(super) &'a [u8]);

impl<'a> Reader<'a> {
    pub(super) fn take(&mut self, len: usize) -> Result<&'a [u8], &'static str> {
        let (value, rest) = self
            .0
            .split_at_checked(len)
            .ok_or("truncated PCTM snapshot")?;
        self.0 = rest;
        Ok(value)
    }

    pub(super) fn read<const N: usize>(&mut self) -> Result<[u8; N], &'static str> {
        self.take(N)?
            .try_into()
            .map_err(|_| "truncated PCTM snapshot")
    }

    pub(super) fn count(&mut self) -> Result<usize, &'static str> {
        usize::try_from(u32::from_le_bytes(self.read()?)).map_err(|_| "invalid PCTM snapshot count")
    }
}

pub(super) fn read_row(
    reader: &mut Reader<'_>,
    catalog_size: usize,
    remaining_items: usize,
) -> Result<super::Edges, &'static str> {
    let count = reader.count()?;
    if !super::budget::row_fits(reader.0.len(), remaining_items, count, catalog_size) {
        return Err("invalid PCTM snapshot row size");
    }
    let mut row = Vec::with_capacity(count);
    let mut previous = None;
    for _ in 0..count {
        let index = u32::from_le_bytes(reader.read()?);
        let evidence = f32::from_le_bytes(reader.read()?);
        if index as usize >= catalog_size || previous.is_some_and(|value| value >= index) {
            return Err("invalid PCTM snapshot edge index");
        }
        if !crate::bounds::valid_evidence(evidence) {
            return Err("invalid PCTM snapshot evidence");
        }
        row.push((index, evidence));
        previous = Some(index);
    }
    Ok(row)
}
