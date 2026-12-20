use recommender_engine::{Pctm, Profile};
use sha2::{Digest, Sha256};

#[test]
fn snapshot_round_trips_deterministically() -> Result<(), Box<dyn std::error::Error>> {
    let histories = [vec!["a", "é", "b"], vec!["b", "é", "c"], vec!["only"]];
    for profile in [
        Profile::Ml1m,
        Profile::Ml20m,
        Profile::Beauty,
        Profile::Sports,
        Profile::Toys,
    ] {
        let original = Pctm::fit_histories(profile, &histories)?;
        let bytes = original.serialize()?;
        let reverse_order =
            Pctm::fit_histories(profile, &[&histories[2], &histories[1], &histories[0]])?;
        assert_eq!(bytes, reverse_order.serialize()?);

        let restored = Pctm::deserialize(&bytes)?;
        assert_eq!(bytes, restored.serialize()?);
        for history in [&[][..], &["é"], &["a", "unknown", "a", "b"], &["only"]] {
            let expected = original.recommend_with(history, &["c"], 50)?;
            let actual = restored.recommend_with(history, &["c"], 50)?;
            let with_score_bits = |items: &[recommender_engine::Recommendation<'_>]| {
                items
                    .iter()
                    .map(|item| (item.id.to_owned(), item.score.to_bits()))
                    .collect::<Vec<_>>()
            };
            assert_eq!(with_score_bits(&actual), with_score_bits(&expected));
        }
    }
    Ok(())
}

#[test]
fn snapshot_supports_empty_and_single_item_catalogs() -> Result<(), Box<dyn std::error::Error>> {
    for histories in [&[vec![]][..], &[vec!["one"]]] {
        let original = Pctm::fit_histories(Profile::Ml1m, histories)?;
        let restored = Pctm::deserialize(&original.serialize()?)?;
        assert_eq!(
            original.recommend_with(&[], &[], 50)?,
            restored.recommend_with(&[], &[], 50)?
        );
    }
    Ok(())
}

#[test]
fn snapshot_rejects_corruption() -> Result<(), Box<dyn std::error::Error>> {
    let model = Pctm::fit_histories(Profile::Beauty, &[["a", "b", "c"]])?;
    let mut bytes = model.serialize()?;
    for length in 0..bytes.len() {
        assert!(
            Pctm::deserialize(&bytes[..length]).is_err(),
            "accepted truncation at {length}"
        );
    }

    bytes[12] ^= 1;
    assert_eq!(
        Pctm::deserialize(&bytes).err().as_deref(),
        Some("PCTM snapshot checksum mismatch")
    );
    assert_eq!(
        Pctm::deserialize(&vec![0; 64 * 1024 * 1024 + 1])
            .err()
            .as_deref(),
        Some("invalid PCTM snapshot magic")
    );
    Ok(())
}

#[test]
fn snapshot_rejects_malformed_payload_with_valid_checksum() -> Result<(), Box<dyn std::error::Error>>
{
    let bytes = Pctm::fit_histories(
        Profile::Beauty,
        &[["a", "b", "c"], ["b", "c", "a"], ["c", "a", "b"]],
    )?
    .serialize()?;
    let payload = &bytes[..bytes.len() - 32];
    // All IDs have length one and each row has two edges.
    let first_id = 11;
    let first_prior = 12;
    let first_count = 16;
    let first_edge = 20;
    let first_evidence = 24;
    let second_edge = 28;
    let second_id = 37;
    for (offset, replacement) in [
        (0, &b"BAD!"[..]),
        (4, &[255]),
        (5, &[255]),
        (6, &u32::MAX.to_le_bytes()),
        (10, &[0]),
        (10, &[129]),
        (first_id, &[255]),
        (first_prior, &f32::NAN.to_le_bytes()),
        (first_prior, &1_f32.to_le_bytes()),
        (first_count, &u32::MAX.to_le_bytes()),
        (first_edge, &3_u32.to_le_bytes()),
        (first_evidence, &f32::INFINITY.to_le_bytes()),
        (first_evidence, &0_f32.to_le_bytes()),
        (second_edge, &payload[first_edge..first_edge + 4]),
        (second_id, &payload[first_id..=first_id]),
    ] {
        let mut malformed = payload.to_vec();
        malformed[offset..offset + replacement.len()].copy_from_slice(replacement);
        assert!(
            Pctm::deserialize(&with_checksum(malformed)).is_err(),
            "accepted mutation at {offset}"
        );
    }
    let mut extra = payload.to_vec();
    extra.push(0);
    assert!(
        Pctm::deserialize(&with_checksum(extra)).is_err(),
        "accepted trailing data"
    );
    assert!(
        Pctm::deserialize(&with_checksum(payload[..payload.len() - 1].to_vec())).is_err(),
        "accepted a truncated row"
    );
    Ok(())
}

fn with_checksum(mut payload: Vec<u8>) -> Vec<u8> {
    let hash = Sha256::digest(&payload);
    payload.extend_from_slice(&hash);
    payload
}

#[test]
fn rehashed_bit_mutations_are_rejected_or_round_trip() -> Result<(), Box<dyn std::error::Error>> {
    let bytes = Pctm::fit_histories(Profile::Ml1m, &[["A", "B"], ["A", "C"]])?.serialize()?;
    for position in 0..(bytes.len() - 32) * 8 {
        let mut data = bytes[..bytes.len() - 32].to_vec();
        data[position / 8] ^= 1 << (position % 8);
        let candidate = with_checksum(data);
        if let Ok(model) = Pctm::deserialize(&candidate) {
            assert_eq!(model.serialize()?, candidate);
            let _ = model.recommend_with(&["A"], &[], 2)?;
        }
    }
    Ok(())
}

#[test]
fn restored_priors_must_match_catalog_size() -> Result<(), Box<dyn std::error::Error>> {
    for (history, single) in [(vec!["a"], true), (vec!["a", "b"], false)] {
        let bytes = Pctm::fit_histories(Profile::Ml1m, &[history])?.serialize()?;
        let mut payload = bytes[..bytes.len() - 32].to_vec();
        // Header, one length byte and a one-byte ID precede the first prior.
        for (value, accepted) in [
            (0.0_f32, single),
            (-0.0, single),
            (-1.0, !single),
            (1.0, false),
            (f32::NEG_INFINITY, false),
            (f32::NAN, false),
        ] {
            payload[12..16].copy_from_slice(&value.to_le_bytes());
            assert_eq!(
                Pctm::deserialize(&with_checksum(payload.clone())).is_ok(),
                accepted,
                "single={single}, prior={value}"
            );
        }
    }
    Ok(())
}

#[test]
fn empty_row_cannot_spend_the_next_items_bytes() -> Result<(), Box<dyn std::error::Error>> {
    let bytes = Pctm::fit_histories(Profile::Ml1m, &[["aa"], ["bb"]])?.serialize()?;
    // The catalog fits two minimum-size items. A two-byte first ID leaves only nine bytes.
    let truncated = with_checksum(bytes[..30].to_vec());
    assert_eq!(
        Pctm::deserialize(&truncated).err().as_deref(),
        Some("invalid PCTM snapshot row size")
    );
    Ok(())
}

#[test]
fn fuzz_snapshot_and_query_boundaries() -> Result<(), Box<dyn std::error::Error>> {
    let original =
        Pctm::fit_histories(Profile::Ml1m, &[["a", "b", "c", "a"], ["é", "a", "b", "d"]])?
            .serialize()?;
    let payload = &original[..original.len() - 32];
    let mut state = 0x51a7_2026_u32;
    let mut draw = |bound: usize| {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        state as usize % bound
    };
    let mut accepted = 0;
    for case in 0..10_000 {
        let mut data = payload.to_vec();
        for _ in 0..=draw(7) {
            let pos = draw(data.len());
            data[pos] ^= 1 << draw(8);
        }
        match case % 4 {
            0 => data.truncate(draw(data.len())),
            1 => data.insert(draw(data.len()), 0xff),
            _ => {}
        }
        // Recompute the trailer to exercise parsing beyond checksum rejection.
        data.extend_from_slice(&Sha256::digest(&data));
        let Ok(model) = Pctm::deserialize(&data) else {
            continue;
        };
        accepted += 1;
        assert_eq!(model.serialize()?, data, "case {case}");
        for limit in [0, 51, usize::MAX] {
            assert!(model.recommend_with(&[], &[], limit).is_err());
        }
        let history = vec!["a"; draw(401)];
        let limit = 1 + draw(50);
        match model.recommend_with(&history, &["b"], limit) {
            Ok(items) => {
                assert!(items.len() <= limit);
                let mut seen = std::collections::HashSet::new();
                for item in items {
                    assert!(item.score.is_finite() && seen.insert(item.id));
                    assert!(item.id != "b" && !history.contains(&item.id));
                }
            }
            Err(recommender_engine::PctmError::ScoreOverflow) => {}
            Err(error) => return Err(error.into()),
        }
    }
    assert!((1..10_000).contains(&accepted));
    Ok(())
}

#[test]
fn native_file_length_above_wasm_limit_reaches_validation() {
    let result = Pctm::read_from(&b"bad header"[..], (512 << 20) + 1);
    assert_eq!(result.err().as_deref(), Some("invalid PCTM snapshot magic"));
}
