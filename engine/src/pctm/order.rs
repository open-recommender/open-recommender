use std::cmp::Ordering;

/// Highest score first. Catalogue order breaks ties deterministically.
pub(super) fn compare(a: usize, left: f32, b: usize, right: f32) -> Ordering {
    right.total_cmp(&left).then(a.cmp(&b))
}
