//! Fit and query a PCTM model in process with [`Pctm::fit_histories`] and
//! [`Pctm::recommend`]. The command line and WebAssembly module also share
//! JSON adapters for training and ranking.

mod eligibility;
mod evidence;
mod pctm;
mod profile;
mod ranking;
mod selection;
mod training;

pub use pctm::{Pctm, PctmError, Recommendation};
pub use profile::Profile;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::wasm_bindgen;

const WINDOW: usize = 20;

type Row<I> = (I, Vec<(I, f64)>);

#[derive(Serialize, Deserialize)]
struct Model<I> {
    rows: Vec<Row<I>>,
}

fn tie_key(id: &str) -> [u8; 32] {
    Sha256::digest(id.as_bytes()).into()
}

fn validate_id(id: &str) -> Result<(), String> {
    if (1..=128).contains(&id.len()) {
        Ok(())
    } else {
        Err("item ID must contain 1 to 128 UTF-8 bytes".to_owned())
    }
}

/// Build one sparse model from chronologically ordered histories.
///
/// # Errors
/// Rejects invalid training input or an unsupported catalog size.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn train(json: &str) -> Result<String, String> {
    let request = serde_json::from_str(json).map_err(|_| "invalid training request")?;
    let model = training::train(&request)?;
    serde_json::to_string(&model).map_err(|error| error.to_string())
}

/// Rank the full PCTM catalogue or select from a separate fallback or demo list.
///
/// # Errors
/// Rejects invalid IDs, limits and malformed model rows.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn rank(json: &str) -> Result<String, String> {
    let request = serde_json::from_str(json).map_err(|_| "invalid ranking request")?;
    let result = ranking::rank(&request)?;
    serde_json::to_string(&result).map_err(|error| error.to_string())
}
