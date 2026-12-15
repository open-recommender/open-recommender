use std::cmp::Ordering;

/// Highest score first. Catalogue order breaks ties deterministically.
pub(super) fn compare(a: usize, left: f32, b: usize, right: f32) -> Ordering {
    right.total_cmp(&left).then(a.cmp(&b))
}

/// Rank distinct, eligible candidates without allocating a dense score array.
pub(super) fn sparse_top(candidates: &mut [(usize, f32)], limit: usize) -> &[(usize, f32)] {
    let order = |a: &(usize, f32), b: &(usize, f32)| compare(a.0, a.1, b.0, b.1);
    let best = if candidates.len() > limit {
        candidates.select_nth_unstable_by(limit, order).0
    } else {
        candidates
    };
    best.sort_unstable_by(order);
    best
}

/// Keep the best eligible IDs in order as each catalogue index arrives once.
pub(super) fn top<'a>(scores: &[f32], blocked: &[bool], output: &'a mut [usize]) -> &'a [usize] {
    let mut len = 0;
    for (id, &score) in scores.iter().enumerate() {
        if blocked[id] {
            continue;
        }
        let mut pos = len;
        while pos > 0 {
            let other = output[pos - 1];
            if !compare(id, score, other, scores[other]).is_lt() {
                break;
            }
            if pos < output.len() {
                output[pos] = other;
            }
            pos -= 1;
        }
        if pos < output.len() {
            output[pos] = id;
            len = (len + 1).min(output.len());
        }
    }
    &output[..len]
}

#[test]
fn dense_top_matches_full_sort_for_every_limit() {
    let mut scores: Vec<_> = (0..512_u16).map(f32::from).collect();
    let blocked: Vec<_> = (0..scores.len()).map(|i| i % 3 == 0).collect();
    for case in 0..3 {
        match case {
            1 => scores.reverse(),
            2 => scores.fill(0.0),
            _ => {}
        }
        let mut expected: Vec<_> = (0..scores.len()).filter(|&i| !blocked[i]).collect();
        expected.sort_by(|&a, &b| scores[b].total_cmp(&scores[a]));
        for k in 1..=50 {
            let mut buffer = [0; 50];
            assert_eq!(top(&scores, &blocked, &mut buffer[..k]), &expected[..k]);
        }
    }
}

/// Every weak score order on up to five distinct IDs, in every input order.
#[test]
#[ignore = "finite ordering sweep runs in release CI"]
fn sparse_contract() {
    let levels = [-1.0_f32, -0.0, 0.0, 1.0, f32::MAX];
    let mut permutations = 1;
    let mut assignments = 1;
    let mut cases = 0;
    for len in 0..=5 {
        if len > 0 {
            permutations *= len;
            assignments *= levels.len();
        }
        for code in 0..assignments {
            let mut digits = code;
            let scores = [(); 5].map(|()| {
                let level = digits % levels.len();
                digits /= levels.len();
                level
            });
            let mut expected = [0; 5];
            for i in 0..len {
                let rank = (0..len)
                    .filter(|&j| scores[j] > scores[i] || (scores[j] == scores[i] && j < i))
                    .count();
                expected[rank] = i;
            }
            for permutation in 0..permutations {
                let mut pool = std::array::from_fn::<_, 5, _>(|i| (i, levels[scores[i]]));
                let mut index = permutation;
                for width in (2..=len).rev() {
                    pool.swap(width - 1, index % width);
                    index /= width;
                }
                for limit in 0..=6 {
                    let mut candidates = pool;
                    let actual = sparse_top(&mut candidates[..len], limit);
                    assert_eq!(actual.len(), limit.min(len));
                    for (&(id, score), &want) in actual.iter().zip(&expected) {
                        assert_eq!(id, want);
                        assert_eq!(score.to_bits(), levels[scores[want]].to_bits());
                    }
                    cases += 1;
                }
            }
        }
    }
    assert_eq!(cases, 7 * (1 + 5 + 50 + 750 + 15_000 + 375_000));
}
