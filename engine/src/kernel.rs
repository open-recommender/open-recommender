//! Distance and history kernels using the reference summation order.
use crate::profile::Profile;

impl Profile {
    pub(super) fn distances(self) -> Vec<f32> {
        let window = match self {
            Self::Ml1m | Self::Toys => 20,
            _ => 10,
        };
        (0_u16..window)
            .map(|i| match self {
                Self::Ml1m => 1.0 / f32::from(i + 1),
                Self::Beauty | Self::Sports => 1.0 / libm::sqrtf(f32::from(i + 1)),
                Self::Ml20m => power(0.5, f64::from(i)),
                Self::Toys => power(0.7, f64::from(i)),
            })
            .collect()
    }

    #[expect(clippy::cast_precision_loss, reason = "bounded by 200 events")]
    pub(super) fn weights(self, length: usize) -> Vec<f32> {
        let (head, tail) = self.weight_segments(length);
        let decay = if matches!(self, Self::Sports) {
            0.7
        } else {
            0.6
        };
        let mut weights: Vec<_> = (0..head).map(|i| power(decay, i as f64)).collect();
        if !matches!(self, Self::Beauty) {
            let sum = weight_sum(&weights);
            for w in &mut weights {
                *w = 0.8 * *w / sum;
            }
            if tail > 0 {
                weights.resize(head + tail, tail_weight(tail));
            } else {
                normalize(&mut weights);
            }
        }
        normalize(&mut weights);
        weights
    }
}

// Round the power once to float32. Computing it entirely in float32
// changed the Beauty kernel for 32 of the 50 published history lengths.
#[expect(
    clippy::cast_possible_truncation,
    reason = "reference kernels use float32"
)]
fn power(base: f32, exponent: f64) -> f32 {
    libm::pow(f64::from(base), exponent) as f32
}

// NumPy reduces short vectors in eight lanes. Matching the summation order
// matters when the popularity term and the last two candidates nearly tie.
fn weight_sum(values: &[f32]) -> f32 {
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

fn normalize(weights: &mut [f32]) {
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
fn tail_weight(tail: usize) -> f32 {
    ((1.0 - 0.8) / tail as f64) as f32
}

/// Check every kernel input reachable from a published profile, including empty histories.
#[test]
fn exhaustive_kernel_bounds() {
    for (profile, width) in [
        (Profile::Ml1m, 20),
        (Profile::Ml20m, 10),
        (Profile::Beauty, 10),
        (Profile::Sports, 10),
        (Profile::Toys, 20),
    ] {
        let distances = profile.distances();
        assert_eq!(distances.len(), width);
        assert_eq!(distances[0].to_bits(), 1.0_f32.to_bits());
        assert!(distances.iter().all(|&d| d > 0.0 && d <= 1.0));
        assert!(distances.windows(2).all(|pair| pair[0] > pair[1]));

        let cap = profile.max_history();
        for length in 0..=cap {
            let weights = profile.weights(length);
            assert_eq!(weights.len(), length);
            assert!(weights.iter().all(|&w| w > 0.0 && w <= 1.0));
            if length != 0 {
                let sum: f64 = weights.iter().copied().map(f64::from).sum();
                assert!(
                    (sum - 1.0).abs() <= 4.0 * f64::from(f32::EPSILON),
                    "{profile:?} length {length}, mass {sum}"
                );
            }
        }
        assert_eq!(profile.weights(usize::MAX), profile.weights(cap));
    }
}
