//! Deterministic paired resampling for the offline evaluator.
use std::convert::TryFrom;

pub fn next_state(mut state: u32) -> u32 {
    state ^= state << 13;
    state ^= state >> 17;
    state ^ (state << 5)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn bootstrap(deltas: &[f64]) -> Result<Vec<f64>, String> {
    let size = u32::try_from(deltas.len()).map_err(|_| "too many pairs")?;
    if size == 0 || !deltas.iter().all(|delta| delta.is_finite()) {
        return Err("expected finite paired differences".into());
    }
    // The nonzero xorshift32 cycle has 2^32 - 1 values. Reject its
    // incomplete last block to give each user the same number of slots.
    let ceiling = u32::MAX - u32::MAX % size;
    let mut state = 422;
    let mut draws = Vec::with_capacity(2000);
    for _ in 0..2000 {
        let mut sum = 0.0;
        for _ in deltas {
            loop {
                state = next_state(state);
                if state <= ceiling {
                    break;
                }
            }
            sum += deltas[((state - 1) % size) as usize];
        }
        draws.push(sum / f64::from(size));
    }
    Ok(draws)
}

#[cfg(test)]
mod tests {
    use super::bootstrap;

    #[test]
    fn sampling_requires_finite_pairs() -> Result<(), String> {
        assert!(bootstrap(&[]).is_err());
        assert!(bootstrap(&[f64::NAN]).is_err());
        assert_eq!(bootstrap(&[0.5])?, vec![0.5; 2000]);
        Ok(())
    }
}
