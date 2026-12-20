//! Java holds a read lock during queries and an exclusive lock for mutations.
//! A handle owns exactly one model. No JVM buffer survives the downcall.
use super::{MAX_BYTES, Pctm, dispatch, read};
use std::{panic::catch_unwind, slice};

type Model = Option<Pctm>;

#[unsafe(no_mangle)]
extern "C" fn pctm_new_v1() -> *mut Model {
    Box::into_raw(Box::new(None))
}

// SAFETY: the Java cleaner owns this handle and releases it once after the last call.
#[unsafe(no_mangle)]
unsafe extern "C" fn pctm_drop_v1(handle: *mut Model) {
    drop(unsafe { Box::from_raw(handle) });
}

#[unsafe(no_mangle)]
unsafe extern "C" fn pctm_free_v1(bytes: *mut u8, len: usize) {
    // SAFETY: caller returns the unmodified allocation and length from pctm_call_v1 once.
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(bytes, len)) });
}

#[path = "native_contract.rs"]
mod contract;

// SAFETY: Java supplies a live handle, non-overlapping native input and a writable
// pointer slot. Only operations 1 and 2 require exclusive access to the model.
#[unsafe(no_mangle)]
unsafe extern "C" fn pctm_call_v1(
    handle: *mut Model,
    op: u32,
    input: *const u8,
    len: usize,
    output: *mut *mut u8,
) -> i64 {
    let result = catch_unwind(|| {
        if !contract::valid_input(op, len) {
            return Err("invalid operation or input size".into());
        }
        // SAFETY: even empty input is backed by a live one-byte allocation.
        let data = unsafe { slice::from_raw_parts(input, len) };
        if op <= 2 {
            dispatch(op, data, unsafe { &mut *handle })
        } else {
            read(op, data, unsafe { &*handle }.as_ref())
        }
    })
    .unwrap_or_else(|_| Err("native engine panic".into()));
    let (data, error) = match result {
        Ok(bytes) if bytes.len() <= MAX_BYTES => (bytes, false),
        Ok(_) => (b"output exceeds 64 MiB".to_vec(), true),
        Err(message) => (message.into_bytes(), true),
    };
    let status = contract::status(data.len(), error);
    // SAFETY: output points to the caller's pointer-sized return slot.
    unsafe { output.write(Box::into_raw(data.into_boxed_slice()).cast()) };
    status
}
