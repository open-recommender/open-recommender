// NumPy reduces short vectors in eight lanes. Matching the summation order
// matters when the popularity term and the last two candidates nearly tie.
pub(super) fn weight_sum(values: &[f32]) -> f32 {
    if values.len() > 128 {
        let boundary = (values.len() / 2) / 8 * 8;
        return weight_sum(&values[..boundary]) + weight_sum(&values[boundary..]);
    }
    let (groups, rest) = values.as_chunks::<8>();
    let mut lanes = [0.0; 8];
    for group in groups {
        for (lane, &value) in lanes.iter_mut().zip(group) {
            *lane += value;
        }
    }
    let left = (lanes[0] + lanes[1]) + (lanes[2] + lanes[3]);
    let right = (lanes[4] + lanes[5]) + (lanes[6] + lanes[7]);
    let grouped = left + right;
    rest.iter().fold(grouped, |sum, value| sum + value)
}

pub(super) fn normalize(weights: &mut [f32]) {
    let sum = weight_sum(weights);
    for w in weights {
        *w /= sum;
    }
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "the reference divides the tail mass before converting to float32"
)]
pub(super) fn tail_weight(tail: usize) -> f32 {
    ((1.0 - 0.8) / tail as f64) as f32
}
