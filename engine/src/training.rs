use std::collections::{HashMap, HashSet};

use serde::Deserialize;

use crate::{Model, Row, WINDOW, tie_key, validate_id};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    histories: Vec<Vec<String>>,
    min_support: usize,
    width: usize,
}

/// A distance contributes 1/d each time a pair occurs. Sum within each
/// distance first, so the order of histories does not change roundoff.
#[derive(Clone, Default)]
struct Evidence {
    contributions: [f64; WINDOW],
    last_user: Option<usize>,
    support: usize,
}

impl Evidence {
    #[expect(clippy::cast_precision_loss, reason = "distance is in 1..=20")]
    fn add(&mut self, user: usize, offset: usize) {
        self.contributions[offset] += 1.0 / (offset + 1) as f64;
        if self.last_user != Some(user) {
            self.last_user = Some(user);
            self.support += 1;
        }
    }
}

type Occurrence = (usize, usize);

fn index_histories<'a>(
    histories: &'a [Vec<String>],
    catalog: &[&'a str],
) -> (Vec<Vec<usize>>, Vec<Vec<Occurrence>>) {
    let ids: HashMap<_, _> = catalog
        .iter()
        .copied()
        .enumerate()
        .map(|(i, id)| (id, i))
        .collect();
    let mut positions = vec![Vec::new(); catalog.len()];
    let mut indexed = Vec::with_capacity(histories.len());
    for (user, history) in histories.iter().enumerate() {
        let mut timeline = Vec::with_capacity(history.len());
        for (position, id) in history.iter().enumerate() {
            let source = ids[id.as_str()];
            positions[source].push((user, position));
            timeline.push(source);
        }
        indexed.push(timeline);
    }
    (indexed, positions)
}

fn accumulate(
    histories: &[Vec<usize>],
    occurrences: &[Occurrence],
    evidence: &mut [Evidence],
) -> Vec<(usize, f64, usize)> {
    let mut touched = Vec::new();
    for &(user, position) in occurrences {
        let following = histories[user][position + 1..].iter().take(WINDOW);
        for (offset, &target) in following.enumerate() {
            let pair = &mut evidence[target];
            if pair.support == 0 {
                touched.push(target);
            }
            pair.add(user, offset);
        }
    }
    touched
        .into_iter()
        .map(|target| {
            let pair = std::mem::take(&mut evidence[target]);
            (target, pair.contributions.iter().sum(), pair.support)
        })
        .collect()
}

pub(super) fn train(request: &Request) -> Result<Model<&str>, String> {
    if request.min_support == 0 {
        return Err("minSupport must be positive".to_owned());
    }
    let mut unique = HashSet::new();
    for id in request.histories.iter().flatten() {
        validate_id(id)?;
        unique.insert(id.as_str());
    }
    let mut catalog: Vec<_> = unique.into_iter().collect();
    let size = u32::try_from(catalog.len()).map_err(|_| "catalog too large")?;
    catalog.sort_by_cached_key(|&id| (tie_key(id), id));

    let (histories, positions) = index_histories(&request.histories, &catalog);
    // Reuse one scratch row rather than allocating a catalog-sized square matrix.
    let mut evidence = vec![Evidence::default(); catalog.len()];
    let mut rows: Vec<Row<_>> = Vec::with_capacity(catalog.len());
    for (&source, occurrences) in catalog.iter().zip(positions) {
        let mut scores = accumulate(&histories, &occurrences, &mut evidence);
        scores.sort_unstable_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        if request.width != 0 {
            scores.truncate(request.width);
        }
        // The public demo suppresses rare edges *after* the width cutoff.
        let neighbors = scores
            .into_iter()
            .filter(|&(_, _, support)| support >= request.min_support)
            .map(|(id, count, _)| (catalog[id], libm::log1p(count * f64::from(size) / 150.0)))
            .collect();
        rows.push((source, neighbors));
    }
    Ok(Model { rows })
}
