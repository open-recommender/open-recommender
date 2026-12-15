use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::{
    Row,
    pctm::{Catalog, Pctm},
    selection::select,
    tie_key,
    transitions::WINDOW,
    validate_id,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    history: Vec<String>,
    pctm: Option<Catalog>,
    rows: Vec<Row<String>>,
    popular: Vec<String>,
    seed: Vec<String>,
    excluded: Vec<String>,
    limit: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum Strategy {
    Personalized,
    Popular,
    Seed,
    Empty,
}

#[derive(Serialize)]
pub(super) struct Recommendation {
    items: Vec<String>,
    strategy: Strategy,
}

type RowIndex<'a> = HashMap<&'a str, &'a [(String, f64)]>;

fn index_rows(rows: &[Row<String>]) -> Result<RowIndex<'_>, String> {
    let mut index = HashMap::with_capacity(rows.len());
    let mut seen = HashSet::new();
    for (source, neighbors) in rows {
        validate_id(source)?;
        if index
            .insert(source.as_str(), neighbors.as_slice())
            .is_some()
        {
            return Err("duplicate model row".to_owned());
        }
        seen.clear();
        for (target, score) in neighbors {
            validate_id(target)?;
            if !score.is_finite() || *score <= 0.0 || !seen.insert(target) {
                return Err("invalid model edge".to_owned());
            }
        }
    }
    Ok(index)
}

#[expect(clippy::cast_precision_loss, reason = "tail length is at most 13")]
fn weights(len: usize) -> impl Iterator<Item = f64> {
    // Fixed powers of 0.6, newest first. Short histories use the entire mass.
    let head = [
        1.0,
        0.6,
        0.36,
        0.215_999_999_999_999_97,
        0.1296,
        0.077_759_999_999_999_98,
        0.046_655_999_999_999_99,
    ];
    let recent = len.min(head.len());
    let tail = len - recent;
    let mass = if tail == 0 { 1.0 } else { 0.8 };
    let sum: f64 = head[..recent].iter().sum();
    let decay = head.into_iter().take(recent).map(move |w| w / sum * mass);
    decay.chain((0..tail).map(move |_| 0.2 / tail as f64))
}

fn score<'a>(history: &[String], rows: &RowIndex<'a>) -> Result<Vec<&'a str>, String> {
    let mut scores = HashMap::<&str, f64>::new();
    let recent = history.iter().rev().take(WINDOW);
    let weights = weights(recent.len());
    for (source, weight) in recent.zip(weights) {
        if let Some(&neighbors) = rows.get(source.as_str()) {
            for (id, strength) in neighbors {
                let total = scores.entry(id).or_default();
                *total += weight * strength;
                if !total.is_finite() {
                    return Err("model score overflow".to_owned());
                }
            }
        }
    }
    let mut ordered: Vec<_> = scores
        .into_iter()
        .map(|(id, value)| (id, value, tie_key(id)))
        .collect();
    ordered.sort_unstable_by(|a, b| b.1.total_cmp(&a.1).then(a.2.cmp(&b.2)).then(a.0.cmp(b.0)));
    Ok(ordered.into_iter().map(|(id, _, _)| id).collect())
}

pub(super) fn rank(request: &Request) -> Result<Recommendation, String> {
    if !crate::bounds::valid_limit(request.limit) {
        return Err("limit must be 1 to 50".to_owned());
    }
    if let Some(catalog) = &request.pctm {
        if !request.popular.is_empty() || !request.seed.is_empty() {
            return Err("PCTM cannot blend starter or popularity lists".to_owned());
        }
        let model = Pctm::from_rows(catalog, &request.rows).map_err(|error| error.to_string())?;
        let items: Vec<_> = model
            .recommend_items(&request.history, &request.excluded, request.limit)
            .map_err(|error| error.to_string())?
            .into_iter()
            .map(|item| item.id.to_owned())
            .collect();
        let strategy = if items.is_empty() {
            Strategy::Empty
        } else {
            Strategy::Personalized
        };
        return Ok(Recommendation { items, strategy });
    }
    let blocked = request.excluded.iter().chain(&request.history);
    let fallback = request.popular.iter().chain(&request.seed);
    for id in blocked.clone().chain(fallback.clone()) {
        validate_id(id)?;
    }

    let excluded: HashSet<_> = blocked.map(String::as_str).collect();
    let personalized = score(&request.history, &index_rows(&request.rows)?)?;
    let candidates = personalized
        .iter()
        .copied()
        .chain(fallback.map(String::as_str));
    let mut output = [""; 50];
    let items = select(candidates, &mut output[..request.limit], |id| {
        excluded.contains(id)
    });
    let strategy = match items.first() {
        Some(id) if personalized.contains(id) => Strategy::Personalized,
        Some(id) if request.popular.iter().any(|item| item == id) => Strategy::Popular,
        Some(_) => Strategy::Seed,
        None => Strategy::Empty,
    };
    Ok(Recommendation {
        items: items.iter().map(|&id| id.to_owned()).collect(),
        strategy,
    })
}

#[test]
fn every_fallback_window_has_normalized_mass() {
    for length in 0..=WINDOW {
        let values: Vec<_> = weights(length).collect();
        assert_eq!(values.len(), length);
        assert!(values.iter().all(|&v| v > 0.0 && v <= 1.0));
        if length > 0 {
            assert!((values.iter().sum::<f64>() - 1.0).abs() <= 8.0 * f64::EPSILON);
        }
        if length > 7 {
            assert!((values[..7].iter().sum::<f64>() - 0.8).abs() <= 8.0 * f64::EPSILON);
            assert!((values[7..].iter().sum::<f64>() - 0.2).abs() <= 8.0 * f64::EPSILON);
        }
    }
}
