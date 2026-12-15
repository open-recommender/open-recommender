pub(super) const WINDOW: usize = 20;

/// Events after this occurrence, clipped to the same user and the profile window.
pub(super) fn successors(history: &[usize], position: usize, width: usize) -> &[usize] {
    let tail = &history[position + 1..];
    &tail[..tail.len().min(width)]
}

/// Accumulate at each distance before weighting, independent of viewer order.
#[derive(Clone, Default)]
pub(super) struct Evidence {
    pub(super) contributions: [f64; WINDOW],
    last_user: Option<usize>,
    pub(super) support: usize,
}

impl Evidence {
    #[expect(clippy::cast_precision_loss, reason = "distance is in 1..=20")]
    pub(super) fn add(&mut self, user: usize, offset: usize, legacy: bool) {
        self.contributions[offset] += if legacy {
            1.0 / (offset + 1) as f64
        } else {
            1.0
        };
        if self.last_user != Some(user) {
            self.last_user = Some(user);
            self.support += 1;
        }
    }
}
