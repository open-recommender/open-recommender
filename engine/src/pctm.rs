//! Full-catalogue Probabilistic Collaborative Transition Model (PCTM).

use std::{
    collections::{HashMap, HashSet},
    fmt,
};

use serde::Deserialize;

use crate::{Row, profile::Profile, selection::select, tie_key, training, validate_id};

#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::wasm_bindgen;

/// An item and its score within the current query, ordered by descending score.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Recommendation<'a> {
    /// Item ID borrowed from the model.
    pub id: &'a str,
    /// PCTM ranking score, which can exceed one.
    pub score: f32,
}

/// An error fitting or querying a PCTM model.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum PctmError {
    /// An item ID fell outside the 1 to 128 UTF-8 byte range.
    InvalidItemId,
    /// The catalogue exceeded the supported item count.
    CatalogTooLarge,
    /// An item frequency exceeded the supported count.
    FrequencyOverflow,
    /// The query limit fell outside the 1 to 50 range.
    InvalidLimit,
    /// The model contained invalid evidence or an incomplete row.
    InvalidModel(&'static str),
    /// The calculated score exceeded the finite float32 range.
    ScoreOverflow,
}

impl fmt::Display for PctmError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::InvalidItemId => "item ID must contain 1 to 128 UTF-8 bytes",
            Self::CatalogTooLarge => "catalog too large",
            Self::FrequencyOverflow => "frequency overflow",
            Self::InvalidLimit => "limit must be 1 to 50",
            Self::InvalidModel(message) => message,
            Self::ScoreOverflow => "model score overflow",
        })
    }
}

impl std::error::Error for PctmError {}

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
    /// Fit an immutable model from one oldest-first item history per user.
    ///
    /// # Errors
    /// Rejects invalid item IDs, excessive frequencies and oversized catalogues.
    pub fn fit_histories<S: AsRef<str>>(
        profile: Profile,
        histories: &[impl AsRef<[S]>],
    ) -> Result<Self, PctmError> {
        let model = training::train_histories(histories, 1, 0, Some(profile))?;
        let mut counts = HashMap::new();
        for id in histories.iter().flat_map(AsRef::as_ref).map(AsRef::as_ref) {
            let n = counts.entry(id).or_insert(0_u32);
            *n = n.checked_add(1).ok_or(PctmError::FrequencyOverflow)?;
        }
        let catalog = counts
            .into_iter()
            .map(|(id, n)| (id.to_owned(), n))
            .collect();
        Self::from_rows(&Catalog { profile, catalog }, &model.rows)
    }

    /// Rank the catalogue against an oldest-first history.
    ///
    /// The result excludes all IDs in the history and exclusion list, and may
    /// contain fewer items than requested. Ties are sorted by ascending SHA-256
    /// of the item ID. Unknown IDs are accepted.
    ///
    /// # Errors
    /// Rejects invalid IDs, limits outside 1 to 50 and non-finite scores.
    pub fn recommend(
        &self,
        history: &[&str],
        excluded: &[&str],
        limit: usize,
    ) -> Result<Vec<Recommendation<'_>>, PctmError> {
        self.recommend_items(history, excluded, limit)
    }

    // The serving path reads just the rows for the recent history. The
    // catalogue and popularity prior must still cover every training item.
    #[expect(
        clippy::cast_possible_truncation,
        reason = "the reference stores float32 evidence and log frequencies"
    )]
    pub(super) fn from_rows<I: AsRef<str>>(
        data: &Catalog,
        rows: &[Row<I>],
    ) -> Result<Self, PctmError> {
        let mut entries: Vec<_> = data.catalog.iter().collect();
        entries.sort_by_cached_key(|(id, _)| (tie_key(id), id));
        let mut index = HashMap::with_capacity(entries.len());
        let mut catalog = Vec::with_capacity(entries.len());
        let mut counts = Vec::with_capacity(entries.len());
        for (id, count) in entries {
            validate_id(id).map_err(|_| PctmError::InvalidItemId)?;
            if *count == 0 || index.insert(id.clone(), catalog.len()).is_some() {
                return Err(PctmError::InvalidModel("invalid training frequencies"));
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
            let &src = index
                .get(source.as_ref())
                .ok_or(PctmError::InvalidModel("unknown source"))?;
            if indexed[src].is_some() {
                return Err(PctmError::InvalidModel("duplicate source"));
            }
            seen.clear();
            let mut values = Vec::with_capacity(edges.len());
            for (item, score) in edges {
                let &id = index
                    .get(item.as_ref())
                    .ok_or(PctmError::InvalidModel("unknown candidate"))?;
                let value = *score as f32;
                if !seen.insert(id) || !value.is_finite() || value <= 0.0 {
                    return Err(PctmError::InvalidModel("invalid transition evidence"));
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

    pub(super) fn recommend_items<S: AsRef<str>>(
        &self,
        history: &[S],
        excluded: &[S],
        limit: usize,
    ) -> Result<Vec<Recommendation<'_>>, PctmError> {
        if !(1..=50).contains(&limit) {
            return Err(PctmError::InvalidLimit);
        }
        let mut blocked = vec![false; self.catalog.len()];
        for id in history.iter().chain(excluded).map(AsRef::as_ref) {
            validate_id(id).map_err(|_| PctmError::InvalidItemId)?;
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
            if let Some(&i) = self.index.get(source.as_ref()) {
                let row = self.rows[i]
                    .as_ref()
                    .ok_or(PctmError::InvalidModel("missing history row"))?;
                for &(id, evidence) in row {
                    scores[id] += weight * evidence;
                }
            }
        }
        // Also score items with zero transition counts. They can win after correction.
        for (value, prior) in scores.iter_mut().zip(&self.log_popularity) {
            *value += self.profile.popularity() * prior;
            if !value.is_finite() {
                return Err(PctmError::ScoreOverflow);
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
            .map(|&id| Recommendation {
                id: self.catalog[id].as_str(),
                score: scores[id],
            })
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
        Self::fit_histories(input.profile, &input.histories).map_err(|error| error.to_string())
    }

    /// Rank the full catalogue against a JSON history and optional exclusions.
    /// Set `withScores` to inspect the selected (ID, score) pairs offline.
    ///
    /// # Errors
    /// Rejects invalid IDs, limits and non-finite scores.
    pub fn rank(&self, json: &str) -> Result<String, String> {
        let query: Query = serde_json::from_str(json).map_err(|_| "invalid PCTM query")?;
        let items = self
            .recommend_items(&query.history, &query.excluded, query.limit)
            .map_err(|error| error.to_string())?;
        if query.with_scores {
            let scores: Vec<_> = items
                .into_iter()
                .map(|item| (item.id, item.score))
                .collect();
            serde_json::to_string(&scores)
        } else {
            let ids: Vec<_> = items.into_iter().map(|item| item.id).collect();
            serde_json::to_string(&ids)
        }
        .map_err(|error| error.to_string())
    }
}
