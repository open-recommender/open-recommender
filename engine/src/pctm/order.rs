use std::cmp::Ordering;

/// Highest score first. Catalogue order breaks ties deterministically.
pub(super) fn compare(a: usize, left: f32, b: usize, right: f32) -> Ordering {
    right.total_cmp(&left).then(a.cmp(&b))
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
