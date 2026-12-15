//! Stream database rows in catalogue order, then the catalogue. Separate
//! strings avoid the host limit on a single JSON string.

/// A target can be claimed once per source. Invalid evidence never changes its stamp.
pub fn claim_target(previous: &mut Option<usize>, source: usize, score: f64) -> bool {
    if *previous == Some(source) || !score.is_finite() || score <= 0.0 {
        return false;
    }
    *previous = Some(source);
    true
}

#[cfg(feature = "adapters")]
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn train_storage(json: &str, profile: &str) -> Result<Vec<String>, String> {
    use crate::{PctmError, Profile, training};

    let profile: Profile = profile.parse().map_err(str::to_owned)?;
    let histories: Vec<Vec<training::Item>> =
        serde_json::from_str(json).map_err(|_| "invalid training histories")?;
    let mut rows = Vec::new();
    let mut number = ryu_js::Buffer::new();
    let mut previous = Vec::new();
    let mut source = 0;
    let trained = training::train_histories(&histories, Some(profile), |catalog, _, mut scores| {
        let mut bytes = Vec::new();
        previous.resize(catalog.len(), None);
        training::sort_scores(&mut scores);
        bytes.push(b'[');
        for (i, (target, score, _)) in scores.into_iter().enumerate() {
            let seen = previous
                .get_mut(target)
                .ok_or(PctmError::InvalidModel("unknown target"))?;
            if !claim_target(seen, source, score) {
                return Err(PctmError::InvalidModel("invalid transition"));
            }
            if i != 0 {
                bytes.push(b',');
            }
            bytes.push(b'[');
            serde_json::to_writer(&mut bytes, catalog[target])
                .map_err(|_| PctmError::InvalidModel("item encoding"))?;
            // Preserve JSON.stringify rounding and signed payload bytes.
            bytes.push(b',');
            bytes.extend_from_slice(number.format_finite(score).as_bytes());
            bytes.push(b']');
        }
        bytes.push(b']');
        rows.push(String::from_utf8(bytes).map_err(|_| PctmError::InvalidModel("row encoding"))?);
        source += 1;
        Ok(())
    })
    .map_err(|error| error.to_string())?;
    let catalog: Vec<_> = trained
        .catalog
        .into_iter()
        .zip(trained.frequencies)
        .collect();
    rows.push(serde_json::to_string(&catalog).map_err(|error| error.to_string())?);
    Ok(rows)
}

#[cfg(all(test, feature = "adapters"))]
mod tests {
    use super::train_storage;

    #[test]
    fn storage_records() -> Result<(), String> {
        assert_eq!(train_storage("[]", "ml1m")?, ["[]"]);
        assert!(train_storage(r#"[[""]]"#, "ml1m").is_err());
        assert_eq!(
            train_storage(r#"[["x"],["x"]]"#, "ml1m")?,
            ["[]", "[[\"x\",2]]"]
        );
        Ok(())
    }
}
