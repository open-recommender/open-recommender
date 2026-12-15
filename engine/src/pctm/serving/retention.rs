//! The store owns the handle. Only complete, opted-in batches can stay loaded.
pub fn finish<T>(
    rows: &mut [Option<T>],
    requested: impl Iterator<Item = usize>,
    resident: bool,
    success: bool,
) {
    if !resident || !success {
        for id in requested {
            rows[id] = None;
        }
    }
}
