//! PCTM v1 stores 9 fixed bytes per item and 8 bytes per transition.
const ITEM_FIELDS_SIZE: usize = 9;
pub const MIN_ITEM_SIZE: usize = ITEM_FIELDS_SIZE + 1;
const EDGE_SIZE: usize = 8;
#[cfg(not(target_arch = "wasm32"))]
pub const MAX_SIZE: usize = isize::MAX as usize;
#[cfg(target_arch = "wasm32")]
pub const MAX_SIZE: usize = 512 * 1024 * 1024;

/// Include a complete row in the encoded length, or reject it before allocation.
pub fn append_row(limit: usize, size: usize, id_bytes: usize, edges: usize) -> Option<usize> {
    let size = size.checked_add(ITEM_FIELDS_SIZE)?.checked_add(id_bytes)?;
    let total = size.checked_add(edges.checked_mul(EDGE_SIZE)?)?;
    (total <= limit).then_some(total)
}

/// Reserve at least one byte of ID for each following item, even for an empty row.
pub fn row_fits(bytes: usize, remaining: usize, edges: usize, items: usize) -> bool {
    if edges > items || remaining > bytes / MIN_ITEM_SIZE {
        return false;
    }
    edges <= (bytes - remaining * MIN_ITEM_SIZE) / EDGE_SIZE
}

/// Sparse ranking pays for every visited edge. Stop at the first row
/// that consumes the remaining budget, without summing unbounded widths.
/// Return the edge count as an upper bound on distinct scores.
pub fn sparse_edges(
    items: usize,
    single: bool,
    widths: impl Iterator<Item = usize>,
) -> Option<usize> {
    // A single popular row has no overlapping destinations to amortize hashing.
    let budget = items / if single { 32 } else { 4 };
    let mut remaining = budget;
    for width in widths {
        if width >= remaining {
            return None;
        }
        remaining -= width;
    }
    (remaining > 0).then_some(budget - remaining)
}
