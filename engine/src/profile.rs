//! Frozen PCTM settings from Spotify Research's configs/table1.json.

use serde::Deserialize;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Profile {
    Ml1m,
    Ml20m,
    Beauty,
    Sports,
    Toys,
}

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
                Self::Ml20m => libm::powf(0.5, f32::from(i)),
                Self::Toys => libm::powf(0.7, f32::from(i)),
            })
            .collect()
    }

    pub(super) fn tau(self) -> f32 {
        match self {
            Self::Ml1m => 150.0,
            Self::Ml20m => 225.0,
            Self::Beauty => 11_250.0,
            Self::Sports | Self::Toys => 15_000.0,
        }
    }

    pub(super) fn popularity(self) -> f32 {
        match self {
            Self::Ml1m => -0.4,
            Self::Ml20m => -0.5,
            Self::Beauty => -0.04,
            Self::Sports | Self::Toys => 0.0,
        }
    }

    pub(super) fn max_history(self) -> usize {
        match self {
            Self::Ml1m | Self::Ml20m => 200,
            _ => 50,
        }
    }

    #[expect(clippy::cast_precision_loss, reason = "bounded by 200 events")]
    pub(super) fn weights(self, length: usize) -> Vec<f32> {
        let n = length.min(self.max_history());
        let (head, decay) = match self {
            Self::Beauty => (n, 0.6),
            Self::Sports => (n.min(10), 0.7),
            _ => (n.min(7), 0.6),
        };
        let mut weights: Vec<_> = (0..head).map(|i| libm::powf(decay, i as f32)).collect();
        if !matches!(self, Self::Beauty) {
            let sum = weight_sum(&weights);
            for w in &mut weights {
                *w = 0.8 * *w / sum;
            }
            if n > head {
                weights.resize(n, tail_weight(n - head));
            } else {
                normalize(&mut weights);
            }
        }
        normalize(&mut weights);
        weights
    }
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
