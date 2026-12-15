//! Little-endian fields shared by the v1 snapshot writer and reader.
// Standalone Kani harnesses compile without the Rust 2021 prelude.
use std::convert::{TryFrom, TryInto};

pub(super) const MAX_SIZE_ERROR: &str = "PCTM snapshot exceeds 64 MiB";

pub(super) fn append_u32(bytes: &mut Vec<u8>, value: usize) -> Result<(), &'static str> {
    let value = u32::try_from(value).map_err(|_| MAX_SIZE_ERROR)?;
    bytes.extend(value.to_le_bytes());
    Ok(())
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
