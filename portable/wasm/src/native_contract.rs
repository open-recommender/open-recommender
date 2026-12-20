use super::MAX_BYTES;

pub(super) fn valid_input(op: u32, len: usize) -> bool {
    (1..=4).contains(&op) && len <= MAX_BYTES
}

pub(super) fn status(len: usize, failed: bool) -> i64 {
    let n = len as i64;
    if failed { !n } else { n }
}
