use std::collections::{HashMap, HashSet};

use crate::{
    PctmError,
    profile::Profile,
    tie_key,
    transitions::{Evidence, WINDOW, successors},
    validate_id,
};

#[cfg(feature = "adapters")]
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    pub(super) histories: Vec<Vec<String>>,
    pub(super) min_support: usize,
    pub(super) width: usize,
    pub(super) profile: Option<Profile>,
}

#[cfg(feature = "adapters")]
use crate::Model;

// Borrow unescaped IDs directly from the JSON input for the duration of fitting.
#[cfg(feature = "adapters")]
#[derive(serde::Deserialize)]
pub(super) struct Item<'a>(#[serde(borrow)] std::borrow::Cow<'a, str>);

#[cfg(feature = "adapters")]
impl AsRef<str> for Item<'_> {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

type Occurrence = (usize, usize);

fn index_histories<S: AsRef<str>>(
    histories: &[impl AsRef<[S]>],
    catalog: &[&str],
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
        let history = history.as_ref();
        let mut timeline = Vec::with_capacity(history.len());
        for (position, id) in history.iter().enumerate() {
            let source = ids[id.as_ref()];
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
    distances: Option<&[f32]>,
) -> Vec<(usize, f64, usize)> {
    let mut touched = Vec::new();
    for &(user, position) in occurrences {
        let width = distances.map_or(WINDOW, <[f32]>::len);
        for (offset, &target) in successors(&histories[user], position, width)
            .iter()
            .enumerate()
        {
            let pair = &mut evidence[target];
            if pair.support == 0 {
                touched.push(target);
            }
            pair.add(user, offset, distances.is_none());
        }
    }
    touched
        .into_iter()
        .map(|target| {
            let pair = std::mem::take(&mut evidence[target]);
            let count = match distances {
                None => pair.contributions.iter().sum(),
                Some(weights) => {
                    #[expect(
                        clippy::cast_possible_truncation,
                        reason = "PCTM uses float32 sparse counts"
                    )]
                    let weighted: f32 = pair
                        .contributions
                        .iter()
                        .zip(weights)
                        .map(|(&n, &w)| n as f32 * w)
                        .sum();
                    f64::from(weighted)
                }
            };
            (target, count, pair.support)
        })
        .collect()
}

#[cfg(feature = "adapters")]
pub(super) fn train(request: &Request) -> Result<Model<&str>, String> {
    if request.min_support == 0 {
        return Err("minSupport must be positive".to_owned());
    }
    if !crate::policy::valid_policy(
        request.profile.is_some(),
        request.width == 0,
        request.min_support == 1,
    ) {
        return Err("PCTM requires full rows and minSupport 1".to_owned());
    }
    let trained = train_histories(
        &request.histories,
        request.profile,
        |catalog, size, mut scores| {
            sort_scores(&mut scores);
            if request.width != 0 {
                scores.truncate(request.width);
            }
            // The filtered KuaiRand experiment suppresses rare edges *after* the width cutoff.
            let neighbors = scores
                .into_iter()
                .filter(|&(_, _, support)| support >= request.min_support)
                .map(|(id, count, _)| {
                    (
                        catalog[id],
                        if request.profile.is_some() {
                            count
                        } else {
                            libm::log1p(count * f64::from(size) / 150.0)
                        },
                    )
                })
                .collect();
            Ok(neighbors)
        },
    )
    .map_err(|error| error.to_string())?;
    Ok(Model {
        rows: trained.catalog.into_iter().zip(trained.rows).collect(),
        frequencies: trained.frequencies,
    })
}

pub(super) struct Training<'a, R> {
    pub(super) catalog: Vec<&'a str>,
    pub(super) frequencies: Vec<u32>,
    pub(super) rows: Vec<R>,
}

// Only the JSON adapter needs named, sorted rows. The resident model keeps indices.
pub(super) fn train_histories<'a, S: AsRef<str> + 'a, R>(
    histories: &'a [impl AsRef<[S]>],
    profile: Option<Profile>,
    mut row: impl FnMut(&[&'a str], u32, Vec<(usize, f64, usize)>) -> Result<R, PctmError>,
) -> Result<Training<'a, R>, PctmError> {
    let distances = profile.map(Profile::distances);
    let mut unique = HashSet::new();
    for id in histories.iter().flat_map(AsRef::as_ref).map(AsRef::as_ref) {
        validate_id(id).map_err(|_| PctmError::InvalidItemId)?;
        unique.insert(id);
    }
    let mut catalog: Vec<_> = unique.into_iter().collect();
    let size = u32::try_from(catalog.len()).map_err(|_| PctmError::CatalogTooLarge)?;
    catalog.sort_by_cached_key(|&id| (tie_key(id), id));

    let (histories, positions) = index_histories(histories, &catalog);
    let mut rows = Vec::with_capacity(catalog.len());
    let mut frequencies = Vec::with_capacity(catalog.len());
    let mut emit = |frequency: usize, mut scores: Vec<(usize, f64, usize)>| {
        frequencies.push(u32::try_from(frequency).map_err(|_| PctmError::FrequencyOverflow)?);
        // The denominator of the posterior is constant across candidate items.
        if let Some(profile) = profile {
            for (_, count, _) in &mut scores {
                #[expect(
                    clippy::cast_possible_truncation,
                    clippy::cast_precision_loss,
                    reason = "reference PCTM stores float32 evidence"
                )]
                // A double-precision log rounded afterwards can reverse close ranks.
                let value =
                    crate::evidence::log_evidence(*count as f32 * size as f32 / profile.tau());
                *count = f64::from(value);
            }
        }
        rows.push(row(&catalog, size, scores)?);
        Ok(())
    };

    // Each worker owns complete source rows. Preserve both per-row addition
    // order and the catalogue order expected by the storage adapter.
    #[cfg(not(target_arch = "wasm32"))]
    let workers = if catalog.len() >= 4096
        && catalog.len() <= 65536
        && histories.iter().map(Vec::len).sum::<usize>() >= 1_000_000
    {
        std::thread::available_parallelism().map_or(1, |n| n.get().min(4))
    } else {
        1
    };
    #[cfg(target_arch = "wasm32")]
    let workers = 1;

    if workers == 1 {
        let mut evidence = vec![Evidence::default(); catalog.len()];
        for occurrences in positions {
            emit(
                occurrences.len(),
                accumulate(
                    &histories,
                    &occurrences,
                    &mut evidence,
                    distances.as_deref(),
                ),
            )?;
        }
    } else {
        #[cfg(not(target_arch = "wasm32"))]
        parallel_rows(&histories, &positions, distances.as_deref(), workers, emit)?;
    }
    Ok(Training {
        catalog,
        frequencies,
        rows,
    })
}

#[cfg(feature = "adapters")]
pub(super) fn sort_scores(scores: &mut [(usize, f64, usize)]) {
    scores.sort_unstable_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
}

#[cfg(not(target_arch = "wasm32"))]
fn parallel_rows(
    histories: &[Vec<usize>],
    positions: &[Vec<Occurrence>],
    distances: Option<&[f32]>,
    workers: usize,
    mut emit: impl FnMut(usize, Vec<(usize, f64, usize)>) -> Result<(), PctmError>,
) -> Result<(), PctmError> {
    std::thread::scope(|scope| {
        let mut receivers = Vec::with_capacity(workers);
        for lane in 0..workers {
            let (tx, rx) = std::sync::mpsc::sync_channel(4);
            receivers.push(rx);
            std::thread::Builder::new()
                .spawn_scoped(scope, move || {
                    let mut evidence = vec![Evidence::default(); positions.len()];
                    for occurrences in positions.iter().skip(lane).step_by(workers) {
                        let scores = accumulate(histories, occurrences, &mut evidence, distances);
                        if tx.send(scores).is_err() {
                            break;
                        }
                    }
                })
                .map_err(|_| PctmError::InvalidModel("could not start training worker"))?;
        }
        for (i, occurrences) in positions.iter().enumerate() {
            let scores = receivers[i % workers]
                .recv()
                .map_err(|_| PctmError::InvalidModel("training worker stopped"))?;
            emit(occurrences.len(), scores)?;
        }
        Ok(())
    })
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn parallel_preserves_rows() -> Result<(), PctmError> {
    let histories = vec![vec![0, 1, 1, 2, 0], vec![2, 0, 1, 2]];
    let positions = vec![
        vec![(0, 0), (0, 4), (1, 1)],
        vec![(0, 1), (0, 2), (1, 2)],
        vec![(0, 3), (1, 0), (1, 3)],
        vec![],
    ];
    for profile in [
        Profile::Ml1m,
        Profile::Ml20m,
        Profile::Sports,
        Profile::Beauty,
        Profile::Toys,
    ] {
        let weights = profile.distances();
        let mut scratch = vec![Evidence::default(); positions.len()];
        let mut rows = positions.iter();
        parallel_rows(
            &histories,
            &positions,
            Some(&weights),
            3,
            |count, scores| {
                let row = rows.next().ok_or(PctmError::InvalidModel("extra row"))?;
                assert_eq!(row.len(), count);
                assert_eq!(
                    scores,
                    accumulate(&histories, row, &mut scratch, Some(&weights))
                );
                Ok(())
            },
        )?;
        assert!(rows.next().is_none());
    }
    Ok(())
}
