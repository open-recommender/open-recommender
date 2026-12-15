//! Frozen PCTM settings from Spotify Research's configs/table1.json.

/// A published PCTM parameter set.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(
    feature = "adapters",
    derive(serde::Deserialize),
    serde(try_from = "String")
)]
#[repr(u8)]
pub enum Profile {
    /// `MovieLens` 1M.
    Ml1m = 0,
    /// `MovieLens` 20M.
    Ml20m = 1,
    /// Amazon Beauty.
    Beauty = 2,
    /// Amazon Sports and Outdoors.
    Sports = 3,
    /// Amazon Toys and Games.
    Toys = 4,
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
    pub(super) fn tag(self) -> u8 {
        self as u8
    }

    pub(super) fn from_tag(tag: u8) -> Option<Self> {
        [
            Self::Ml1m,
            Self::Ml20m,
            Self::Beauty,
            Self::Sports,
            Self::Toys,
        ]
        .get(usize::from(tag))
        .copied()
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

    /// Number of recent events with exponential decay, then equally weighted events.
    pub(super) fn weight_segments(self, length: usize) -> (usize, usize) {
        let n = length.min(self.max_history());
        let head = match self {
            Self::Beauty => n,
            Self::Sports => n.min(10),
            _ => n.min(7),
        };
        (head, n - head)
    }

    pub(super) fn max_history(self) -> usize {
        match self {
            Self::Ml1m | Self::Ml20m => 200,
            _ => 50,
        }
    }
}
