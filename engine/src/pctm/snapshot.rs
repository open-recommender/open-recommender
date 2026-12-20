//! PCTM snapshot v1. All multibyte fields are little-endian.
//!
//! Header: "PCTM", u8 version, u8 profile, u32 catalog size.
//! Per item, in catalog order: u8 ID length, UTF-8 ID bytes, f32 log prior,
//! u32 edge count, then (u32 destination index, f32 evidence) per edge.
//! Edges are sorted by destination index. The SHA-256 trailer covers every
//! preceding byte.

use std::{collections::HashMap, str};

use sha2::{Digest, Sha256};

use super::{
    Pctm,
    budget::{self, MAX_SIZE, MIN_ITEM_SIZE},
    codec::{MAX_SIZE_ERROR, Reader, append_u32, read_row},
};
use crate::{Profile, tie_key};

#[cfg(all(feature = "adapters", target_arch = "wasm32"))]
use wasm_bindgen::prelude::wasm_bindgen;

const MAGIC: &[u8; 4] = b"PCTM";
const VERSION: u8 = 1;
const HEADER_SIZE: usize = 10;
const CHECKSUM_SIZE: usize = 32;

#[cfg_attr(all(feature = "adapters", target_arch = "wasm32"), wasm_bindgen)]
impl Pctm {
    /// Serialize the model as a portable, versioned binary snapshot.
    ///
    /// # Errors
    /// Rejects incomplete models and snapshots exceeding platform limits.
    pub fn serialize(&self) -> Result<Vec<u8>, String> {
        let size = self.snapshot_size()?;
        let mut bytes = Vec::new();
        bytes.try_reserve_exact(size).map_err(|e| e.to_string())?;
        self.encode(&mut bytes)?;
        Ok(bytes)
    }

    /// Load and validate a model snapshot.
    ///
    /// # Errors
    /// Rejects unsupported versions, checksum failures, invalid model data,
    /// and snapshots exceeding platform limits.
    pub fn deserialize(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() > MAX_SIZE {
            return Err(MAX_SIZE_ERROR.into());
        }
        if bytes.len() < HEADER_SIZE + CHECKSUM_SIZE {
            return Err("truncated PCTM snapshot".into());
        }
        Self::read_from(bytes, bytes.len())
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl Pctm {
    /// Stream a model to a new file. Existing files are never overwritten.
    ///
    /// # Errors
    /// Returns encoding or filesystem errors.
    pub fn save(&self, path: impl AsRef<std::path::Path>) -> std::io::Result<()> {
        use std::io::{BufWriter, Error, Write};
        let path = path.as_ref();
        let file = std::fs::File::create_new(path)?;
        let mut writer = BufWriter::with_capacity(65536, file);
        let result = self
            .write_to(&mut writer)
            .map_err(Error::other)
            .and_then(|()| writer.flush())
            .and_then(|()| writer.get_ref().sync_all());
        drop(writer);
        if result.is_err() {
            let _ = std::fs::remove_file(path);
        }
        result
    }

    /// Stream and validate a trusted model file.
    ///
    /// # Errors
    /// Returns filesystem, length or snapshot validation errors.
    pub fn load(path: impl AsRef<std::path::Path>) -> std::io::Result<Self> {
        use std::io::{BufReader, Error, ErrorKind};
        let file = std::fs::File::open(path)?;
        let length = usize::try_from(file.metadata()?.len())
            .map_err(|_| Error::new(ErrorKind::InvalidData, MAX_SIZE_ERROR))?;
        Self::read_from(BufReader::with_capacity(65536, file), length)
            .map_err(|message| Error::new(ErrorKind::InvalidData, message))
    }
}

impl Pctm {
    fn snapshot_size(&self) -> Result<usize, String> {
        let mut size = HEADER_SIZE + CHECKSUM_SIZE;
        for (id, row) in self.catalog.iter().zip(&self.rows) {
            let row = row.as_ref().ok_or("PCTM snapshot requires every row")?;
            size = budget::append_row(MAX_SIZE, size, id.len(), row.len()).ok_or(MAX_SIZE_ERROR)?;
        }

        Ok(size)
    }

    /// Write a v1 snapshot one row at a time. Discard partial output on error.
    ///
    /// # Errors
    /// Returns an error for incomplete models or failed writes.
    pub fn write_to(&self, mut output: impl std::io::Write) -> Result<(), String> {
        self.snapshot_size()?;
        self.encode(&mut output)
    }

    fn encode(&self, output: &mut impl std::io::Write) -> Result<(), String> {
        let mut digest = Sha256::new();
        let mut emit = |chunk: &[u8]| -> Result<(), String> {
            output.write_all(chunk).map_err(|e| e.to_string())?;
            digest.update(chunk);
            Ok(())
        };
        let mut bytes = Vec::new();
        bytes.extend_from_slice(MAGIC);
        bytes.extend([VERSION, self.profile.tag()]);
        append_u32(&mut bytes, self.catalog.len())?;
        emit(&bytes)?;
        for ((id, &prior), row) in self
            .catalog
            .iter()
            .zip(&self.log_popularity)
            .zip(&self.rows)
        {
            bytes.clear();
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
                bytes.extend(super::codec::encode_edge(index, evidence));
            }
            emit(&bytes)?;
        }

        output
            .write_all(&digest.finalize())
            .map_err(|e| e.to_string())
    }

    /// Read one trusted v1 snapshot of the specified byte length.
    ///
    /// # Errors
    /// Rejects malformed, incomplete, oversized or corrupt data.
    pub fn read_from(mut input: impl std::io::Read, length: usize) -> Result<Self, String> {
        read_model(&mut input, length).map_err(str::to_owned)
    }
}

fn read_model(input: &mut impl std::io::Read, length: usize) -> Result<Pctm, &'static str> {
    if length > MAX_SIZE {
        return Err(MAX_SIZE_ERROR);
    }
    let mut remaining = length
        .checked_sub(CHECKSUM_SIZE)
        .ok_or("truncated PCTM snapshot")?;
    let mut digest = Sha256::new();
    let mut read = |bytes: &mut [u8]| {
        remaining = remaining
            .checked_sub(bytes.len())
            .ok_or("truncated PCTM snapshot")?;
        input
            .read_exact(bytes)
            .map_err(|_| "truncated PCTM snapshot")?;
        digest.update(&*bytes);
        Ok::<usize, &'static str>(remaining)
    };
    let mut header = [0; HEADER_SIZE];
    let available = read(&mut header)?;
    let mut reader = Reader(&header);
    if reader.take(MAGIC.len())? != MAGIC {
        return Err("invalid PCTM snapshot magic");
    }
    if reader.read()? != [VERSION] {
        return Err("unsupported PCTM snapshot version");
    }
    let [tag] = reader.read()?;
    let profile = Profile::from_tag(tag).ok_or("invalid PCTM snapshot profile")?;
    let count = reader.count()?;
    if count > available / MIN_ITEM_SIZE {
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
    let mut frame = Vec::new();
    for i in 0..count {
        let mut byte = [0];
        read(&mut byte)?;
        let len = byte[0];
        if !crate::bounds::valid_id_len(usize::from(len)) {
            return Err("invalid PCTM snapshot item ID length");
        }
        let mut id_bytes = [0; 128];
        let name = &mut id_bytes[..usize::from(len)];
        read(name)?;
        let id = str::from_utf8(name).map_err(|_| "invalid PCTM snapshot item ID encoding")?;
        let key = (tie_key(id), id.to_owned());
        if previous.as_ref().is_some_and(|value| value >= &key) {
            return Err("invalid PCTM snapshot catalog order");
        }
        previous = Some(key);

        let mut field = [0; 4];
        read(&mut field)?;
        let prior = f32::from_le_bytes(field);
        if !crate::bounds::valid_log_prior(count, prior) {
            return Err("invalid PCTM snapshot log prior");
        }
        let available = read(&mut field)?;
        let edges = u32::from_le_bytes(field) as usize;
        if !budget::row_fits(available, count - i - 1, edges, count) {
            return Err("invalid PCTM snapshot row size");
        }
        frame.clear();
        frame.extend(field);
        frame.resize(4 + edges * 8, 0);
        read(&mut frame[4..])?;
        let row = read_row(&mut Reader(&frame), count, 0)?;
        model.index.insert(id.to_owned(), i);
        model.catalog.push(id.to_owned());
        model.log_popularity.push(prior);
        model.rows.push(Some(row));
    }
    if remaining != 0 {
        return Err("unexpected trailing PCTM snapshot data");
    }
    let mut checksum = [0; CHECKSUM_SIZE];
    input
        .read_exact(&mut checksum)
        .map_err(|_| "truncated PCTM snapshot")?;
    if digest.finalize().as_slice() != checksum {
        return Err("PCTM snapshot checksum mismatch");
    }
    model.rebuild_order();
    Ok(model)
}

#[cfg(all(feature = "adapters", target_arch = "wasm32"))]
mod stream {
    use super::{Pctm, wasm_bindgen};
    use std::io::{self, BufReader, BufWriter, Read, Write};
    use wasm_bindgen::JsValue;

    #[wasm_bindgen]
    extern "C" {
        #[wasm_bindgen(typescript_type = "{ read(chunk: Uint8Array): number }")]
        pub type Source;
        #[wasm_bindgen(method, catch, js_name = read)]
        fn pull(this: &Source, chunk: &mut [u8]) -> Result<usize, JsValue>;

        #[wasm_bindgen(typescript_type = "{ write(chunk: Uint8Array): number }")]
        pub type Sink;
        #[wasm_bindgen(method, catch, js_name = write)]
        fn push(this: &Sink, chunk: &[u8]) -> Result<usize, JsValue>;
    }

    impl Read for Source {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.pull(buf)
                .ok()
                .filter(|&n| n <= buf.len())
                .ok_or_else(|| io::Error::other("snapshot read failed"))
        }
    }

    impl Write for Sink {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.push(buf)
                .ok()
                .filter(|&n| n <= buf.len())
                .ok_or_else(|| io::Error::other("snapshot write failed"))
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[wasm_bindgen]
    impl Pctm {
        #[wasm_bindgen(js_name = save)]
        pub fn save_sink(&self, sink: Sink) -> Result<(), String> {
            let mut writer = BufWriter::with_capacity(65536, sink);
            self.write_to(&mut writer)?;
            writer.flush().map_err(|e| e.to_string())
        }
        #[wasm_bindgen(js_name = load)]
        pub fn load_source(source: Source, length: usize) -> Result<Self, String> {
            Self::read_from(BufReader::with_capacity(65536, source), length)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_over_64_mib_round_trips() -> Result<(), Box<dyn std::error::Error>> {
        let ids: Vec<_> = (0..2900).map(|i| i.to_string()).collect();
        let histories: Vec<_> = ids.iter().map(|id| [id.as_str()]).collect();
        let mut model = Pctm::fit_histories(Profile::Ml1m, &histories)?;
        let edges: Vec<_> = (0..2900).map(|i| (i, 1.0)).collect();
        model.rows.fill(Some(edges));
        let bytes = model.serialize()?;
        assert!(bytes.len() > 64 << 20);
        drop(model);
        let restored = Pctm::deserialize(&bytes)?;
        assert!(restored.serialize()? == bytes);
        assert!(Pctm::read_from(std::io::empty(), MAX_SIZE + 1).is_err());
        Ok(())
    }
}
