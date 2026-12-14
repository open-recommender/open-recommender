//! Frozen PCTM settings from Spotify Research's configs/table1.json.

/// A published PCTM parameter set.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(
    feature = "adapters",
    derive(serde::Deserialize),
    serde(try_from = "String")
)]
pub enum Profile {
    /// `MovieLens` 1M.
    Ml1m,
    /// `MovieLens` 20M.
    Ml20m,
    /// Amazon Beauty.
    Beauty,
    /// Amazon Sports and Outdoors.
    Sports,
    /// Amazon Toys and Games.
    Toys,
}

impl std::str::FromStr for Profile {
    type Err = &'static str;

    fn from_str(name: &str) -> Result<Self, Self::Err> {
        match name {
            "ml1m" => Ok(Self::Ml1m),
            "ml20m" => Ok(Self::Ml20m),
            "beauty" => Ok(Self::Beauty),
            "sports" => Ok(Self::Sports),
            "toys" => Ok(Self::Toys),
            _ => Err("unknown PCTM profile"),
        }
    }
}

#[cfg(feature = "adapters")]
impl TryFrom<String> for Profile {
    type Error = &'static str;

    fn try_from(name: String) -> Result<Self, Self::Error> {
        name.parse()
    }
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
                Self::Ml20m => power(0.5, f64::from(i)),
                Self::Toys => power(0.7, f64::from(i)),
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
        let mut weights: Vec<_> = (0..head).map(|i| power(decay, i as f64)).collect();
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
