//! The host can access the input and output buffers through Wasm linear memory.
//! Each instance owns its model and accepts one call at a time.

use std::cell::RefCell;

use recommender_engine::{Pctm, Profile};
use serde::{Deserialize, Serialize};

#[path = "native_contract.rs"]
mod contract;

#[derive(Default)]
struct State {
    input: Vec<u8>,
    output: Vec<u8>,
    model: Option<Pctm>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::new(State::default());
}

#[derive(Deserialize)]
struct Fit {
    profile: String,
    histories: Vec<Vec<String>>,
}

#[derive(Deserialize)]
struct Query {
    history: Vec<String>,
    excluded: Vec<String>,
    limit: usize,
}

#[derive(Serialize)]
struct Item<'a> {
    id: &'a str,
    score: f32,
}

#[unsafe(no_mangle)]
extern "C" fn abi_version() -> u32 {
    1
}

#[unsafe(no_mangle)]
extern "C" fn input_buffer(size: usize) -> *mut u8 {
    reserve(1, size)
}

#[unsafe(no_mangle)]
extern "C" fn snapshot_buffer(size: usize) -> *mut u8 {
    reserve(2, size)
}

fn reserve(operation: u32, size: usize) -> *mut u8 {
    STATE.with_borrow_mut(|state| {
        state.output = Vec::new();
        if !contract::valid_input(operation, size) {
            state.input.clear();
            return std::ptr::null_mut();
        }
        state.input.resize(size, 0);
        state.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
extern "C" fn output_buffer() -> *const u8 {
    STATE.with_borrow(|state| state.output.as_ptr())
}

#[unsafe(no_mangle)]
extern "C" fn output_size() -> usize {
    STATE.with_borrow(|state| state.output.len())
}

#[unsafe(no_mangle)]
extern "C" fn execute(operation: u32) -> u32 {
    STATE.with_borrow_mut(|state| {
        let input = std::mem::take(&mut state.input);
        state.output = Vec::new();
        if !contract::valid_input(operation, input.len()) {
            state.output = b"invalid operation or input size".to_vec();
            return 1;
        }
        match dispatch(operation, &input, &mut state.model) {
            Ok(output) if contract::valid_output(operation, output.len()) => {
                state.output = output;
                0
            }
            Ok(_) => {
                state.output = b"output exceeds operation limit".to_vec();
                1
            }
            Err(error) => {
                state.output = error.into_bytes();
                1
            }
        }
    })
}

fn dispatch(operation: u32, input: &[u8], model: &mut Option<Pctm>) -> Result<Vec<u8>, String> {
    match operation {
        1 => {
            let fit: Fit = serde_json::from_slice(input).map_err(|error| error.to_string())?;
            let profile: Profile = fit.profile.parse()?;
            *model = Some(Pctm::fit_histories(profile, &fit.histories).map_err(|e| e.to_string())?);
            Ok(Vec::new())
        }
        2 => {
            *model = Some(Pctm::deserialize(input)?);
            Ok(Vec::new())
        }
        _ => read(operation, input, model.as_ref()),
    }
}

fn read(operation: u32, input: &[u8], model: Option<&Pctm>) -> Result<Vec<u8>, String> {
    match operation {
        3 => model.ok_or("load or fit a model first")?.serialize(),
        4 => {
            let query: Query = serde_json::from_slice(input).map_err(|error| error.to_string())?;
            let history: Vec<_> = query.history.iter().map(String::as_str).collect();
            let excluded: Vec<_> = query.excluded.iter().map(String::as_str).collect();
            let items: Vec<_> = model
                .ok_or("load or fit a model first")?
                .recommend_with(&history, &excluded, query.limit)
                .map_err(|e| e.to_string())?
                .into_iter()
                .map(|item| Item {
                    id: item.id,
                    score: item.score,
                })
                .collect();
            serde_json::to_vec(&items).map_err(|error| error.to_string())
        }
        _ => Err("unknown operation".into()),
    }
}

#[cfg(not(target_arch = "wasm32"))]
mod native;
