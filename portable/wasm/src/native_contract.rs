use super::MAX_BYTES;

pub(super) fn valid_input(op: u32, len: usize) -> bool {
    (1..=5).contains(&op) && len <= MAX_BYTES
}

pub(super) fn status(len: usize, failed: bool) -> i64 {
    let n = len as i64;
    if failed { !n } else { n }
}

pub(super) fn take<'a>(input: &mut &'a [u8], count: usize) -> Option<&'a [u8]> {
    let (bytes, rest) = input.split_at_checked(count)?;
    *input = rest;
    Some(bytes)
}
