//! Share the service's SHA-256 tie keys across offline baselines.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn baseline_keys(json: &str) -> Result<Vec<u8>, String> {
    let ids: Vec<String> = serde_json::from_str(json).map_err(|_| "invalid baseline IDs")?;
    Ok(ids.iter().flat_map(|id| crate::tie_key(id)).collect())
}

#[cfg(test)]
mod tests {
    use super::baseline_keys;

    #[test]
    fn preserve_key_order() -> Result<(), String> {
        let keys = baseline_keys(r#"["a","b","a"]"#)?;
        assert_eq!(keys.len(), 96);
        assert_eq!(keys[0], 0xca);
        assert_eq!(keys[32], 0x3e);
        assert_eq!(keys[..32], keys[64..]);
        Ok(())
    }
}
