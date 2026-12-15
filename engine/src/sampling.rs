//! Deterministic paired resampling for the offline evaluator.
use std::convert::TryFrom;

pub fn next_state(mut state: u32) -> u32 {
    state ^= state << 13;
    state ^= state >> 17;
    state ^ (state << 5)
}

const SEED: u32 = 422;

// The xorshift cycle has 2^32 - 1 slots. Keep only complete blocks.
pub fn cutoff(size: u32) -> u32 {
    u32::MAX - u32::MAX % size
}

pub fn accepted_index(state: u32, size: u32, ceiling: u32) -> Option<u32> {
    if state > ceiling {
        return None;
    }
    Some((state - 1) % size)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn bootstrap(deltas: &[f64]) -> Result<Vec<f64>, String> {
    let size = u32::try_from(deltas.len()).map_err(|_| "too many pairs")?;
    if size == 0 || !deltas.iter().all(|delta| delta.is_finite()) {
        return Err("expected finite paired differences".into());
    }
    let ceiling = cutoff(size);
    let mut state = SEED;
    let mut draws = Vec::with_capacity(2000);
    for _ in 0..2000 {
        let mut sum = 0.0;
        for _ in deltas {
            loop {
                state = next_state(state);
                if let Some(index) = accepted_index(state, size, ceiling) {
                    sum += deltas[index as usize];
                    break;
                }
            }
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

/// Injectivity plus first return after MAX steps gives one full nonzero orbit.
#[test]
#[ignore = "full u32 sweep runs in the formal workflow"]
fn exhaustive_cycle_and_cutoffs() {
    let mut state = SEED;
    for size in 1..=u32::MAX {
        state = next_state(state);
        assert_eq!(state == SEED, size == u32::MAX);
        let n = u64::from(size);
        assert_eq!(u64::from(cutoff(size)), (u64::from(u32::MAX) / n) * n);
    }
}
