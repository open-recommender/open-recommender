//! Binary rows use a version byte followed by the v1 snapshot row codec.
//! A JSON catalogue and its little-endian starting offset end the frame.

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
pub fn train_storage(json: &str, profile: &str) -> Result<Vec<u8>, String> {
    use crate::{PctmError, Profile, training};

    let profile: Profile = profile.parse().map_err(str::to_owned)?;
    let histories: Vec<Vec<training::Item>> =
        serde_json::from_str(json).map_err(|_| "invalid training histories")?;
    let mut rows = Vec::new();

    let mut previous = Vec::new();
    let mut source = 0;
    let trained = training::train_histories(&histories, Some(profile), |catalog, _, mut scores| {
        previous.resize(catalog.len(), None);
        scores.sort_unstable_by_key(|&(target, _, _)| target);
        rows.push(1);
        rows.extend(
            u32::try_from(scores.len())
                .map_err(|_| PctmError::CatalogTooLarge)?
                .to_le_bytes(),
        );
        for (target, score, _) in scores {
            let seen = previous
                .get_mut(target)
                .ok_or(PctmError::InvalidModel("unknown target"))?;
            if !claim_target(seen, source, score) {
                return Err(PctmError::InvalidModel("invalid transition"));
            }
            #[expect(
                clippy::cast_possible_truncation,
                reason = "training widens float32 evidence to f64"
            )]
            let evidence = score as f32;
            let index = u32::try_from(target).map_err(|_| PctmError::CatalogTooLarge)?;
            rows.extend(crate::pctm::codec::encode_edge(index, evidence));
        }
        source += 1;
        Ok(())
    })
    .map_err(|error| error.to_string())?;
    let catalog: Vec<_> = trained
        .catalog
        .into_iter()
        .zip(trained.frequencies)
        .collect();
    let offset = u32::try_from(rows.len()).map_err(|_| "training frame too large")?;
    serde_json::to_writer(&mut rows, &catalog).map_err(|error| error.to_string())?;
    rows.extend(offset.to_le_bytes());
    Ok(rows)
}

#[cfg(all(test, feature = "adapters"))]
mod tests {
    use super::train_storage;

    #[test]
    fn storage_records() -> Result<(), String> {
        assert_eq!(train_storage("[]", "ml1m")?, b"[]\0\0\0\0");
        assert!(train_storage(r#"[[""]]"#, "ml1m").is_err());
        assert_eq!(
            train_storage(r#"[["x"],["x"]]"#, "ml1m")?,
            b"\x01\0\0\0\0[[\"x\",2]]\x05\0\0\0"
        );
        Ok(())
    }
}
