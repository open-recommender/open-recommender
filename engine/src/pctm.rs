//! Full-catalogue Probabilistic Collaborative Transition Model (PCTM).

mod budget;
pub(crate) mod codec;
mod order;
#[cfg(all(feature = "adapters", any(test, target_arch = "wasm32")))]
pub(crate) mod serving;
mod snapshot;

use std::{
    collections::{HashMap, HashSet},
    fmt,
};

#[cfg(feature = "adapters")]
use crate::Row;
use crate::{profile::Profile, training, validate_id};

#[cfg(all(feature = "adapters", target_arch = "wasm32"))]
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

#[cfg(feature = "adapters")]
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Catalog {
    pub(super) profile: Profile,
    pub(super) catalog: Vec<(String, u32)>,
}

// The snapshot and training catalogue both use 32-bit destination indices.
type Edges = Vec<(u32, f32)>;

/// An immutable model owned by its caller. No user histories or global state.
#[cfg_attr(all(feature = "adapters", target_arch = "wasm32"), wasm_bindgen)]
pub struct Pctm {
    profile: Profile,
    catalog: Vec<String>,
    index: HashMap<String, usize>,
    rows: Vec<Option<Edges>>,
    log_popularity: Vec<f32>,
    prior_order: Vec<usize>,
}

#[cfg(feature = "adapters")]
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Fit<'a> {
    profile: Profile,
    #[serde(borrow)]
    histories: Vec<Vec<training::Item<'a>>>,
}

#[cfg(feature = "adapters")]
#[derive(serde::Deserialize)]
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
    /// Fit the default `MovieLens` 1M profile on one oldest-first history per user.
    ///
    /// # Errors
    /// Returns the same training errors as [`Self::fit_histories`].
    pub fn fit<S: AsRef<str>>(histories: &[impl AsRef<[S]>]) -> Result<Self, PctmError> {
        Self::fit_histories(Profile::Ml1m, histories)
    }

    /// Fit an immutable model from one oldest-first item history per user.
    ///
    /// # Errors
    /// Rejects invalid item IDs, excessive frequencies and oversized catalogues.
    pub fn fit_histories<S: AsRef<str>>(
        profile: Profile,
        histories: &[impl AsRef<[S]>],
    ) -> Result<Self, PctmError> {
        let trained = training::train_histories(histories, Some(profile), |_, _, scores| {
            let mut row = Vec::with_capacity(scores.len());
            for (id, score, _) in scores {
                #[expect(
                    clippy::cast_possible_truncation,
                    reason = "PCTM evidence was widened from f32"
                )]
                let value = score as f32;
                if !crate::bounds::valid_evidence(value) {
                    return Err(PctmError::InvalidModel("invalid transition evidence"));
                }
                row.push((
                    u32::try_from(id).map_err(|_| PctmError::CatalogTooLarge)?,
                    value,
                ));
            }
            Ok(Some(row))
        })?;
        let entries = trained.catalog.into_iter().zip(trained.frequencies);
        let mut fitted = Self::from_sorted(profile, entries, trained.rows)?;
        fitted.rebuild_order();
        Ok(fitted)
    }

    fn prior(&self, id: usize) -> f32 {
        0.0 + self.profile.popularity() * self.log_popularity[id]
    }

    fn rebuild_order(&mut self) {
        let mut order: Vec<_> = (0..self.catalog.len()).collect();
        order.sort_unstable_by(|&a, &b| order::compare(a, self.prior(a), b, self.prior(b)));
        self.prior_order = order;
    }

    // Both paths validate the same IDs and visit evidence in the same order.
    fn visit<S: AsRef<str>>(
        &self,
        history: &[S],
        excluded: &[S],
        mut block: impl FnMut(usize),
        mut add: impl FnMut(usize, f32),
    ) -> Result<(), PctmError> {
        for id in history.iter().chain(excluded).map(AsRef::as_ref) {
            validate_id(id).map_err(|_| PctmError::InvalidItemId)?;
            if let Some(&i) = self.index.get(id) {
                block(i);
            }
        }
        for (weight, source) in self
            .profile
            .weights(history.len())
            .into_iter()
            .zip(history.iter().rev())
        {
            if let Some(&i) = self.index.get(source.as_ref()) {
                for &(id, evidence) in self.rows[i]
                    .as_ref()
                    .ok_or(PctmError::InvalidModel("missing history row"))?
                {
                    add(id as usize, weight * evidence);
                }
            }
        }
        Ok(())
    }

    fn sparse<S: AsRef<str>>(
        &self,
        history: &[S],
        excluded: &[S],
        limit: usize,
        edges: usize,
    ) -> Result<Vec<Recommendation<'_>>, PctmError> {
        let mut blocked = HashSet::with_capacity(history.len().min(self.profile.max_history()));
        // Repeated rows may touch the same IDs. Bound speculative allocation.
        let mut scores = HashMap::with_capacity(edges.min(1024));
        self.visit(
            history,
            excluded,
            |i| {
                blocked.insert(i);
            },
            |id, value| {
                *scores.entry(id).or_insert(0.0_f32) += value;
            },
        )?;
        // Untouched items retain their prior order. Any beyond the first k
        // eligible ones already lose to k peers, even before merging the lists.
        let mut ranked = Vec::with_capacity(scores.len() + limit);
        for (&id, &evidence) in &scores {
            let score = evidence + self.prior(id);
            if !score.is_finite() {
                return Err(PctmError::ScoreOverflow);
            }
            if !blocked.contains(&id) {
                ranked.push((id, score));
            }
        }
        ranked.extend(
            self.prior_order
                .iter()
                .copied()
                .filter(|id| !blocked.contains(id) && !scores.contains_key(id))
                .take(limit)
                .map(|id| (id, self.prior(id))),
        );
        // Each touched ID occurs once in the map. The prior stream is a
        // permutation of the catalog with touched and blocked IDs removed.
        Ok(order::sparse_top(&mut ranked, limit)
            .iter()
            .map(|&(id, score)| Recommendation {
                id: &self.catalog[id],
                score,
            })
            .collect())
    }

    /// Return up to ten unseen items for an oldest-first history.
    /// Use [`Self::recommend_with`] for additional exclusions or a different limit.
    ///
    /// # Errors
    /// Rejects invalid IDs and non-finite scores.
    pub fn recommend(&self, history: &[&str]) -> Result<Vec<Recommendation<'_>>, PctmError> {
        self.recommend_with(history, &[], 10)
    }

    /// Rank the catalogue against an oldest-first history.
    ///
    /// The result excludes all IDs in the history and exclusion list, and may
    /// contain fewer items than requested. Ties are sorted by ascending SHA-256
    /// of the item ID. Unknown IDs are accepted.
    ///
    /// # Errors
    /// Rejects invalid IDs, limits outside 1 to 50 and non-finite scores.
    pub fn recommend_with(
        &self,
        history: &[&str],
        excluded: &[&str],
        limit: usize,
    ) -> Result<Vec<Recommendation<'_>>, PctmError> {
        self.recommend_items(history, excluded, limit)
    }

    // The serving path reads just the rows for the recent history. The
    // catalogue and popularity prior must still cover every training item.
    #[cfg(feature = "adapters")]
    pub(super) fn from_rows<I: AsRef<str>>(
        data: &Catalog,
        rows: &[Row<I>],
    ) -> Result<Self, PctmError> {
        let mut entries: Vec<_> = data.catalog.iter().collect();
        entries.sort_by_cached_key(|(id, _)| (crate::tie_key(id), id));
        let mut model = Self::from_sorted(
            data.profile,
            entries.into_iter().map(|(id, n)| (id.as_str(), *n)),
            vec![None; data.catalog.len()],
        )?;
        model.load_rows(rows)?;
        Ok(model)
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "the reference stores float32 evidence and log frequencies"
    )]
    fn from_sorted<'a>(
        profile: Profile,
        entries: impl ExactSizeIterator<Item = (&'a str, u32)>,
        rows: Vec<Option<Edges>>,
    ) -> Result<Self, PctmError> {
        let mut index = HashMap::with_capacity(entries.len());
        let mut catalog = Vec::with_capacity(entries.len());
        let mut counts = Vec::with_capacity(entries.len());
        for (id, count) in entries {
            validate_id(id).map_err(|_| PctmError::InvalidItemId)?;
            if count == 0 || index.insert(id.to_owned(), catalog.len()).is_some() {
                return Err(PctmError::InvalidModel("invalid training frequencies"));
            }
            catalog.push(id.to_owned());
            counts.push(f64::from(count) + 1.0);
        }
        let sum: f64 = counts.iter().sum();
        let log_popularity = counts
            .into_iter()
            .map(|v| libm::log(v / sum) as f32)
            .collect();
        Ok(Self {
            profile,
            rows,
            catalog,
            index,
            log_popularity,
            prior_order: Vec::new(),
        })
    }

    #[cfg(feature = "adapters")]
    #[expect(
        clippy::cast_possible_truncation,
        reason = "the reference stores float32 evidence"
    )]
    fn load_rows<I: AsRef<str>>(&mut self, rows: &[Row<I>]) -> Result<(), PctmError> {
        let mut seen = HashSet::new();
        for (source, edges) in rows {
            let &src = self
                .index
                .get(source.as_ref())
                .ok_or(PctmError::InvalidModel("unknown source"))?;
            if self.rows[src].is_some() {
                return Err(PctmError::InvalidModel("duplicate source"));
            }
            seen.clear();
            let mut values = Vec::with_capacity(edges.len());
            for (item, score) in edges {
                let &id = self
                    .index
                    .get(item.as_ref())
                    .ok_or(PctmError::InvalidModel("unknown candidate"))?;
                let value = *score as f32;
                if !seen.insert(id) || !crate::bounds::valid_evidence(value) {
                    return Err(PctmError::InvalidModel("invalid transition evidence"));
                }
                values.push((
                    u32::try_from(id).map_err(|_| PctmError::CatalogTooLarge)?,
                    value,
                ));
            }
            self.rows[src] = Some(values);
        }
        Ok(())
    }

    pub(super) fn recommend_items<S: AsRef<str>>(
        &self,
        history: &[S],
        excluded: &[S],
        limit: usize,
    ) -> Result<Vec<Recommendation<'_>>, PctmError> {
        if !crate::bounds::valid_limit(limit) {
            return Err(PctmError::InvalidLimit);
        }
        if !self.prior_order.is_empty()
            && let Some(edges) = budget::sparse_edges(
                self.catalog.len(),
                history.len() == 1,
                history
                    .iter()
                    .rev()
                    .take(self.profile.max_history())
                    .filter_map(|id| self.index.get(id.as_ref()))
                    .filter_map(|&id| self.rows[id].as_ref())
                    .map(Vec::len),
            )
        {
            return self.sparse(history, excluded, limit, edges);
        }
        let mut blocked = vec![false; self.catalog.len()];
        let mut scores = vec![0.0; self.catalog.len()];
        self.visit(
            history,
            excluded,
            |i| blocked[i] = true,
            |id, value| scores[id] += value,
        )?;
        // Also score items with zero transition counts. They can win after correction.
        for (value, prior) in scores.iter_mut().zip(&self.log_popularity) {
            *value += self.profile.popularity() * prior;
            if !value.is_finite() {
                return Err(PctmError::ScoreOverflow);
            }
        }
        let mut output = [0; 50];
        Ok(order::top(&scores, &blocked, &mut output[..limit])
            .iter()
            .map(|&id| Recommendation {
                id: self.catalog[id].as_str(),
                score: scores[id],
            })
            .collect())
    }
}

#[cfg(feature = "adapters")]
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl Pctm {
    /// Fit once for offline evaluation from chronologically ordered histories.
    ///
    /// # Errors
    /// Rejects invalid histories, excessive frequencies and unknown profiles.
    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(js_name = fit))]
    pub fn fit_json(json: &str) -> Result<Self, String> {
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

#[cfg(test)]
mod parity {
    use super::*;

    #[test]
    fn sparse_and_full_scan_agree_bit_for_bit() -> Result<(), PctmError> {
        let ids: Vec<_> = (0..2048).map(|i| i.to_string()).collect();
        let mut training: Vec<_> = ids.chunks(4).collect();
        training.extend(ids.chunks(3).step_by(5));
        for profile in [
            Profile::Ml1m,
            Profile::Ml20m,
            Profile::Sports,
            Profile::Beauty,
            Profile::Toys,
        ] {
            let mut model = Pctm::fit_histories(profile, &training)?;
            let order = std::mem::take(&mut model.prior_order);
            for len in [0, 1, 7, 20, 50, 201] {
                let history: Vec<_> = (0..len).map(|i| ids[(i * 13) % 41].as_str()).collect();
                for limit in [1, 10, 50] {
                    let excluded = ["0", "3", "unknown", "3", "33"];
                    let dense = model.recommend_with(&history, &excluded, limit)?;
                    let expected: Vec<_> = dense
                        .iter()
                        .map(|r| (r.id.to_owned(), r.score.to_bits()))
                        .collect();
                    model.prior_order.clone_from(&order);
                    for edges in [0, 10, usize::MAX] {
                        let actual: Vec<_> = model
                            .sparse(&history, &excluded, limit, edges)?
                            .iter()
                            .map(|r| (r.id.to_owned(), r.score.to_bits()))
                            .collect();
                        assert_eq!(actual, expected);
                    }
                    model.prior_order.clear();
                }
            }
        }
        Ok(())
    }
}
