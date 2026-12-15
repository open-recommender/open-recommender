//! Shared limits for queries, training and snapshot decoding.

pub fn valid_limit(limit: usize) -> bool {
    (1..=50).contains(&limit)
}

pub fn valid_id_len(bytes: usize) -> bool {
    (1..=128).contains(&bytes)
}

pub fn valid_evidence(value: f32) -> bool {
    value.is_finite() && value > 0.0
}

pub fn valid_log_prior(items: usize, value: f32) -> bool {
    items != 0
        && crate::prior::valid_prior(items == 1, value == 0.0, value.is_finite() && value < 0.0)
}

pub(super) fn validate_id(id: &str) -> Result<(), String> {
    if valid_id_len(id.len()) {
        Ok(())
    } else {
        Err("item ID must contain 1 to 128 UTF-8 bytes".to_owned())
    }
}
