//! Full-catalogue Probabilistic Collaborative Transition Model (PCTM).

use std::collections::{HashMap, HashSet};

use serde::Deserialize;

use crate::{Row, profile::Profile, selection::select, tie_key, training, validate_id};

#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::wasm_bindgen;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Catalog {
    pub(super) profile: Profile,
    pub(super) catalog: Vec<(String, u32)>,
}

/// An immutable model owned by its caller. No user histories or global state.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct Pctm {
    profile: Profile,
    catalog: Vec<String>,
    index: HashMap<String, usize>,
    rows: Vec<Option<Vec<(usize, f32)>>>,
    log_popularity: Vec<f32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Fit {
    profile: Profile,
    histories: Vec<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    history: Vec<String>,
    #[serde(default)]
    excluded: Vec<String>,
    limit: usize,
    #[serde(default, rename = "withScores")]
    with_scores: bool,
}

impl Pctm {
    // The serving path reads just the rows for the recent history. The
    // catalogue and popularity prior must still cover every training item.
    #[expect(
        clippy::cast_possible_truncation,
        reason = "the reference stores float32 evidence and log frequencies"
    )]
    pub(super) fn from_rows<I: AsRef<str>>(
        data: &Catalog,
        rows: &[Row<I>],
    ) -> Result<Self, String> {
        let mut entries: Vec<_> = data.catalog.iter().collect();
        entries.sort_by_cached_key(|(id, _)| (tie_key(id), id));
        let mut index = HashMap::with_capacity(entries.len());
        let mut catalog = Vec::with_capacity(entries.len());
        let mut counts = Vec::with_capacity(entries.len());
        for (id, count) in entries {
            validate_id(id)?;
            if *count == 0 || index.insert(id.clone(), catalog.len()).is_some() {
                return Err("invalid training frequencies".to_owned());
            }
            catalog.push(id.clone());
            counts.push(f64::from(*count) + 1.0);
        }
        let sum: f64 = counts.iter().sum();
        let log_popularity = counts
            .into_iter()
            .map(|v| libm::log(v / sum) as f32)
            .collect();
        let mut indexed = vec![None; catalog.len()];
        let mut seen = HashSet::new();
        for (source, edges) in rows {
            let &src = index.get(source.as_ref()).ok_or("unknown source")?;
            if indexed[src].is_some() {
                return Err("duplicate source".to_owned());
            }
            seen.clear();
            let mut values = Vec::with_capacity(edges.len());
            for (item, score) in edges {
                let &id = index.get(item.as_ref()).ok_or("unknown candidate")?;
                let value = *score as f32;
                if !seen.insert(id) || !value.is_finite() || value <= 0.0 {
                    return Err("invalid transition evidence".to_owned());
                }
                values.push((id, value));
            }
            indexed[src] = Some(values);
        }
        Ok(Self {
            profile: data.profile,
            catalog,
            index,
            rows: indexed,
            log_popularity,
        })
    }

    pub(super) fn recommend(
        &self,
        history: &[String],
        excluded: &[String],
        limit: usize,
    ) -> Result<Vec<(&str, f32)>, String> {
        if !(1..=50).contains(&limit) {
            return Err("limit must be 1 to 50".to_owned());
        }
        let mut blocked = vec![false; self.catalog.len()];
        for id in history.iter().chain(excluded) {
            validate_id(id)?;
            if let Some(&i) = self.index.get(id) {
                blocked[i] = true;
            }
        }
        let mut scores = vec![0.0; self.catalog.len()];
        for (weight, source) in self
            .profile
            .weights(history.len())
            .into_iter()
            .zip(history.iter().rev())
        {
            if let Some(&i) = self.index.get(source) {
                let row = self.rows[i].as_ref().ok_or("missing history row")?;
                for &(id, evidence) in row {
                    scores[id] += weight * evidence;
                }
            }
        }
        // Also score items with zero transition counts. They can win after correction.
        for (value, prior) in scores.iter_mut().zip(&self.log_popularity) {
            *value += self.profile.popularity() * prior;
            if !value.is_finite() {
                return Err("model score overflow".to_owned());
            }
        }
        let mut ids: Vec<_> = (0..scores.len()).collect();
        let order = |a: &usize, b: &usize| {
            blocked[*a]
                .cmp(&blocked[*b])
                .then(scores[*b].total_cmp(&scores[*a]))
                .then(a.cmp(b))
        };
        if ids.len() > limit {
            ids.select_nth_unstable_by(limit, order);
            ids.truncate(limit);
        }
        ids.sort_unstable_by(order);
        let mut output = [0; 50];
        Ok(select(ids, &mut output[..limit], |i| blocked[i])
            .iter()
            .map(|&id| (self.catalog[id].as_str(), scores[id]))
            .collect())
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl Pctm {
    /// Fit once for offline evaluation from chronologically ordered histories.
    ///
    /// # Errors
    /// Rejects invalid histories, excessive frequencies and unknown profiles.
    pub fn fit(json: &str) -> Result<Self, String> {
        let input: Fit = serde_json::from_str(json).map_err(|_| "invalid PCTM training input")?;
        let request = training::Request {
            histories: input.histories,
            min_support: 1,
            width: 0,
            profile: Some(input.profile),
        };
        let model = training::train(&request)?;
        let mut counts = HashMap::new();
        for id in request.histories.iter().flatten() {
            let n = counts.entry(id.as_str()).or_insert(0_u32);
            *n = n.checked_add(1).ok_or("frequency overflow")?;
        }
        let catalog = counts
            .into_iter()
            .map(|(id, n)| (id.to_owned(), n))
            .collect();
        Self::from_rows(
            &Catalog {
                profile: input.profile,
                catalog,
            },
            &model.rows,
        )
    }

    /// Rank the full catalogue against a JSON history and optional exclusions.
    /// Set `withScores` to inspect the selected (ID, score) pairs offline.
    ///
    /// # Errors
    /// Rejects invalid IDs, limits and non-finite scores.
    pub fn rank(&self, json: &str) -> Result<String, String> {
        let query: Query = serde_json::from_str(json).map_err(|_| "invalid PCTM query")?;
        let items = self.recommend(&query.history, &query.excluded, query.limit)?;
        if query.with_scores {
            serde_json::to_string(&items)
        } else {
            let ids: Vec<_> = items.into_iter().map(|(id, _)| id).collect();
            serde_json::to_string(&ids)
        }
        .map_err(|error| error.to_string())
    }
}
