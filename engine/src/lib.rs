//! Fit and query a PCTM model in process with [`Pctm::fit_histories`] and
//! [`Pctm::recommend`]. The command line and WebAssembly module also share
//! JSON adapters for training and ranking.

#[cfg(all(feature = "adapters", any(test, target_arch = "wasm32")))]
mod baselines;
mod bounds;
#[cfg(feature = "adapters")]
mod eligibility;
mod evidence;
mod kernel;
mod pctm;
#[cfg(feature = "adapters")]
mod policy;
mod prior;
mod profile;
#[cfg(feature = "adapters")]
mod ranking;
#[cfg(all(feature = "adapters", any(test, target_arch = "wasm32")))]
mod sampling;
#[cfg(feature = "adapters")]
mod selection;
#[cfg(all(feature = "adapters", any(test, target_arch = "wasm32")))]
mod storage;
mod training;
mod transitions;

pub use pctm::{Pctm, PctmError, Recommendation};
pub use profile::Profile;

use sha2::{Digest, Sha256};

#[cfg(all(feature = "adapters", target_arch = "wasm32"))]
use wasm_bindgen::prelude::wasm_bindgen;

#[cfg(feature = "adapters")]
type Row<I> = (I, Vec<(I, f64)>);

#[cfg(feature = "adapters")]
#[derive(serde::Serialize)]
struct Model<I> {
    rows: Vec<Row<I>>,
    frequencies: Vec<u32>,
}

fn tie_key(id: &str) -> [u8; 32] {
    Sha256::digest(id.as_bytes()).into()
}

use bounds::validate_id;

#[cfg(feature = "adapters")]
/// Build one sparse model from chronologically ordered histories.
///
/// # Errors
/// Rejects invalid training input or an unsupported catalog size.
#[cfg_attr(all(feature = "adapters", target_arch = "wasm32"), wasm_bindgen)]
pub fn train(json: &str) -> Result<String, String> {
    let request = serde_json::from_str(json).map_err(|_| "invalid training request")?;
    let model = training::train(&request)?;
    serde_json::to_string(&model).map_err(|error| error.to_string())
}

#[cfg(feature = "adapters")]
/// Rank the full PCTM catalogue or select from a separate fallback or demo list.
///
/// # Errors
/// Rejects invalid IDs, limits and malformed model rows.
#[cfg_attr(all(feature = "adapters", target_arch = "wasm32"), wasm_bindgen)]
pub fn rank(json: &str) -> Result<String, String> {
    let request = serde_json::from_str(json).map_err(|_| "invalid ranking request")?;
    let result = ranking::rank(&request)?;
    serde_json::to_string(&result).map_err(|error| error.to_string())
}
