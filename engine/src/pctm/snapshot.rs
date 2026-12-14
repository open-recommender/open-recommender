//! PCTM snapshot v1. All multibyte fields are little-endian.
//!
//! Header: "PCTM", u8 version, u8 profile, u32 catalog size.
//! Per item, in catalog order: u8 ID length, UTF-8 ID bytes, f32 log prior,
//! u32 edge count, then (u32 destination index, f32 evidence) per edge.
//! Edges are sorted by destination index. The SHA-256 trailer covers every
//! preceding byte.

use std::{collections::HashMap, str};

use sha2::{Digest, Sha256};

use super::Pctm;
use crate::{Profile, tie_key};

#[cfg(all(feature = "adapters", target_arch = "wasm32"))]
use wasm_bindgen::prelude::wasm_bindgen;

const MAGIC: &[u8; 4] = b"PCTM";
const VERSION: u8 = 1;
const HEADER_SIZE: usize = 10;
const CHECKSUM_SIZE: usize = 32;
const ITEM_FIELDS_SIZE: usize = 9;
const MIN_ITEM_SIZE: usize = ITEM_FIELDS_SIZE + 1;
const EDGE_SIZE: usize = 8;
const MAX_SIZE: usize = 64 * 1024 * 1024;
const MAX_SIZE_ERROR: &str = "PCTM snapshot exceeds 64 MiB";

#[cfg_attr(all(feature = "adapters", target_arch = "wasm32"), wasm_bindgen)]
impl Pctm {
    /// Serialize the model as a portable, versioned binary snapshot.
    ///
    /// # Errors
    /// Rejects incomplete models and snapshots larger than 64 MiB.
    pub fn serialize(&self) -> Result<Vec<u8>, String> {
        let mut size = HEADER_SIZE + CHECKSUM_SIZE;
        for (id, row) in self.catalog.iter().zip(&self.rows) {
            let row = row.as_ref().ok_or("PCTM snapshot requires every row")?;
            let item_fields = ITEM_FIELDS_SIZE + id.len();
            let available = (MAX_SIZE - size)
                .checked_sub(item_fields)
                .ok_or(MAX_SIZE_ERROR)?;
            if row.len() > available / EDGE_SIZE {
                return Err(MAX_SIZE_ERROR.into());
            }
            size += item_fields + row.len() * EDGE_SIZE;
        }

        let mut bytes = Vec::with_capacity(size);
        bytes.extend_from_slice(MAGIC);
        bytes.extend([VERSION, profile_tag(self.profile)]);
        append_u32(&mut bytes, self.catalog.len())?;
        for ((id, &prior), row) in self
            .catalog
            .iter()
            .zip(&self.log_popularity)
            .zip(&self.rows)
        {
            bytes.push(u8::try_from(id.len()).map_err(|_| "invalid PCTM snapshot item ID")?);
            bytes.extend_from_slice(id.as_bytes());
            bytes.extend(prior.to_le_bytes());
            let mut edges = row
                .as_ref()
                .ok_or("PCTM snapshot requires every row")?
                .clone();
            edges.sort_unstable_by_key(|&(index, _)| index);
            append_u32(&mut bytes, edges.len())?;
            for (index, evidence) in edges {
                append_u32(&mut bytes, index)?;
                bytes.extend(evidence.to_le_bytes());
            }
        }

        let checksum = Sha256::digest(&bytes);
        bytes.extend_from_slice(&checksum);
        Ok(bytes)
    }

    /// Load and validate a model snapshot.
    ///
    /// # Errors
    /// Rejects unsupported versions, checksum failures, invalid model data,
    /// and snapshots larger than 64 MiB.
    pub fn deserialize(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() > MAX_SIZE {
            return Err(MAX_SIZE_ERROR.into());
        }
        if bytes.len() < HEADER_SIZE + CHECKSUM_SIZE {
            return Err("truncated PCTM snapshot".into());
        }
        let (payload, checksum) = bytes.split_at(bytes.len() - CHECKSUM_SIZE);
        if Sha256::digest(payload).as_slice() != checksum {
            return Err("PCTM snapshot checksum mismatch".into());
        }
        read_model(payload).map_err(str::to_owned)
    }
}

fn profile_tag(profile: Profile) -> u8 {
    match profile {
        Profile::Ml1m => 0,
        Profile::Ml20m => 1,
        Profile::Beauty => 2,
        Profile::Sports => 3,
        Profile::Toys => 4,
    }
}

fn append_u32(bytes: &mut Vec<u8>, value: usize) -> Result<(), &'static str> {
    let value = u32::try_from(value).map_err(|_| MAX_SIZE_ERROR)?;
    bytes.extend(value.to_le_bytes());
    Ok(())
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, len: usize) -> Result<&'a [u8], &'static str> {
        let (value, rest) = self
            .0
            .split_at_checked(len)
            .ok_or("truncated PCTM snapshot")?;
        self.0 = rest;
        Ok(value)
    }

    fn read<const N: usize>(&mut self) -> Result<[u8; N], &'static str> {
        self.take(N)?
            .try_into()
            .map_err(|_| "truncated PCTM snapshot")
    }

    fn count(&mut self) -> Result<usize, &'static str> {
        usize::try_from(u32::from_le_bytes(self.read()?)).map_err(|_| "invalid PCTM snapshot count")
    }
}

fn read_model(payload: &[u8]) -> Result<Pctm, &'static str> {
    let mut reader = Reader(payload);
    if reader.take(MAGIC.len())? != MAGIC {
        return Err("invalid PCTM snapshot magic");
    }
    if reader.read()? != [VERSION] {
        return Err("unsupported PCTM snapshot version");
    }
    let profile = match reader.read()? {
        [0] => Profile::Ml1m,
        [1] => Profile::Ml20m,
        [2] => Profile::Beauty,
        [3] => Profile::Sports,
        [4] => Profile::Toys,
        _ => return Err("invalid PCTM snapshot profile"),
    };
    let count = reader.count()?;
    if count > reader.0.len() / MIN_ITEM_SIZE {
        return Err("invalid PCTM snapshot catalog size");
    }
    let mut model = Pctm {
        profile,
        catalog: Vec::new(),
        index: HashMap::new(),
        rows: Vec::new(),
        log_popularity: Vec::new(),
        prior_order: Vec::new(),
    };
    let mut previous = None;
    for i in 0..count {
        let [len] = reader.read()?;
        if !(1..=128).contains(&len) {
            return Err("invalid PCTM snapshot item ID length");
        }
        let id = str::from_utf8(reader.take(usize::from(len))?)
            .map_err(|_| "invalid PCTM snapshot item ID encoding")?;
        let key = (tie_key(id), id);
        if previous.is_some_and(|value| value >= key) {
            return Err("invalid PCTM snapshot catalog order");
        }
        previous = Some(key);

        let prior = f32::from_le_bytes(reader.read()?);
        if !prior.is_finite() || (count == 1 && prior != 0.0) || (count > 1 && prior >= 0.0) {
            return Err("invalid PCTM snapshot log prior");
        }
        let row = read_row(&mut reader, count, count - i - 1)?;
        model.index.insert(id.to_owned(), i);
        model.catalog.push(id.to_owned());
        model.log_popularity.push(prior);
        model.rows.push(Some(row));
    }
    if !reader.0.is_empty() {
        return Err("unexpected trailing PCTM snapshot data");
    }
    model.rebuild_order();
    Ok(model)
}

fn read_row(
    reader: &mut Reader<'_>,
    catalog_size: usize,
    remaining_items: usize,
) -> Result<Vec<(usize, f32)>, &'static str> {
    let count = reader.count()?;
    let available = reader
        .0
        .len()
        .saturating_sub(remaining_items * MIN_ITEM_SIZE);
    if count > catalog_size || count > available / EDGE_SIZE {
        return Err("invalid PCTM snapshot row size");
    }
    let mut row = Vec::new();
    let mut previous = None;
    for _ in 0..count {
        let index = reader.count()?;
        let evidence = f32::from_le_bytes(reader.read()?);
        if index >= catalog_size || previous.is_some_and(|value| value >= index) {
            return Err("invalid PCTM snapshot edge index");
        }
        if !evidence.is_finite() || evidence <= 0.0 {
            return Err("invalid PCTM snapshot evidence");
        }
        row.push((index, evidence));
        previous = Some(index);
    }
    Ok(row)
}
