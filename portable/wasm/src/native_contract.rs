const MAX_BYTES: usize = 64 << 20;
#[cfg(target_arch = "wasm32")]
const MAX_SNAPSHOT: usize = 512 << 20;
#[cfg(not(target_arch = "wasm32"))]
const MAX_SNAPSHOT: usize = isize::MAX as usize;

pub(super) fn valid_input(op: u32, len: usize) -> bool {
    (1..=7).contains(&op) && len <= if op == 2 { MAX_SNAPSHOT } else { MAX_BYTES }
}

pub(super) fn valid_output(op: u32, len: usize) -> bool {
    len <= if op == 3 { MAX_SNAPSHOT } else { MAX_BYTES }
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn status(len: usize, failed: bool) -> i64 {
    let n = len as i64;
    if failed { !n } else { n }
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn take<'a>(input: &mut &'a [u8], count: usize) -> Option<&'a [u8]> {
    let (bytes, rest) = input.split_at_checked(count)?;
    *input = rest;
    Some(bytes)
}
