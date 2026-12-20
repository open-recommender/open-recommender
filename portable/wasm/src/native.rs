//! Java publishes each model only after its sole mutation, then drains readers before release.
//! A handle owns exactly one model. No JVM buffer survives the downcall.
use super::{Pctm, dispatch, read};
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

use super::contract;

// SAFETY: Java supplies a live handle, non-overlapping native input and a writable
// pointer slot. Mutations require exclusive access to the handle.
#[unsafe(no_mangle)]
unsafe extern "C" fn pctm_call_v1(
    handle: *mut Model,
    op: u32,
    input: *const u8,
    len: usize,
    output: &mut *mut u8,
) -> i64 {
    let result = catch_unwind(|| {
        if !contract::valid_input(op, len) {
            return Err("invalid operation or input size".into());
        }
        // SAFETY: even empty input is backed by a live one-byte allocation.
        let data = unsafe { slice::from_raw_parts(input, len) };
        if matches!(op, 6 | 7) {
            let path = std::str::from_utf8(data).map_err(|_| "invalid UTF-8 path")?;
            if op == 6 {
                let replacement = Pctm::load(path).map_err(|err| err.to_string())?;
                // SAFETY: the caller has exclusive access during replacement.
                unsafe { *handle = Some(replacement) };
            } else {
                // SAFETY: the caller keeps the model alive and immutable during save.
                unsafe { &*handle }
                    .as_ref()
                    .ok_or("missing model")?
                    .save(path)
                    .map_err(|err| err.to_string())?;
            }
            Ok(Vec::new())
        } else if op == 5 {
            binary(data, unsafe { &*handle }.as_ref())
        } else if op <= 2 {
            dispatch(op, data, unsafe { &mut *handle })
        } else {
            read(op, data, unsafe { &*handle }.as_ref())
        }
    })
    .unwrap_or_else(|_| Err("native engine panic".into()));
    let (data, error) = match result {
        Ok(bytes) if contract::valid_output(op, bytes.len()) => (bytes, false),
        Ok(_) => (b"output exceeds operation limit".to_vec(), true),
        Err(message) => (message.into_bytes(), true),
    };
    let status = contract::status(data.len(), error);
    *output = Box::into_raw(data.into_boxed_slice()).cast();
    status
}

fn binary(mut data: &[u8], model: Option<&Pctm>) -> Result<Vec<u8>, String> {
    fn word(data: &mut &[u8]) -> Result<usize, String> {
        let (bytes, rest) = data.split_first_chunk::<4>().ok_or("missing length")?;
        *data = rest;
        Ok(u32::from_be_bytes(*bytes) as usize)
    }
    fn list<'a>(data: &mut &'a [u8]) -> Result<Vec<&'a str>, String> {
        let n = word(data)?;
        if n > data.len() / 4 {
            return Err("truncated list".into());
        }
        let mut ids = Vec::with_capacity(n.min(256));
        for _ in 0..n {
            let size = word(data)?;
            let bytes = contract::take(data, size).ok_or("truncated ID")?;
            ids.push(std::str::from_utf8(bytes).map_err(|_| "invalid UTF-8")?);
        }
        Ok(ids)
    }
    let limit = word(&mut data)?;
    let history = list(&mut data)?;
    let excluded = list(&mut data)?;
    if !data.is_empty() {
        return Err("trailing data".into());
    }
    let items = model
        .ok_or("missing model")?
        .recommend_with(&history, &excluded, limit)
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for item in items {
        out.extend_from_slice(&(item.id.len() as u32).to_be_bytes());
        out.extend_from_slice(item.id.as_bytes());
        out.extend_from_slice(&item.score.to_be_bytes());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_frames() {
        let model = Pctm::fit(&[&["A", "🎧"][..]]).unwrap();
        let request = b"\0\0\0\x01\0\0\0\x01\0\0\0\x01A\0\0\0\0";
        let result = binary(request, Some(&model)).unwrap();
        assert_eq!(&result[4..8], "🎧".as_bytes());
        for end in 0..request.len() {
            assert!(binary(&request[..end], Some(&model)).is_err());
        }
        for pos in [4, 8, 12, 13] {
            let mut wrong = *request;
            wrong[pos] = 255;
            assert!(binary(&wrong, Some(&model)).is_err());
        }
        let mut extra = request.to_vec();
        extra.push(0);
        assert!(binary(&extra, Some(&model)).is_err());
    }

    #[test]
    fn native_ownership() {
        let model = pctm_new_v1();
        let fit = br#"{"profile":"ml1m","histories":[["A","B"]]}"#;
        for (operation, input, success) in [
            (1, fit.as_slice(), true),
            (3, b"", true),
            (5, b"x", false),
            (0, b"", false),
        ] {
            let mut output = std::ptr::null_mut();
            // SAFETY: test owns the unique handle, input slice and return slot.
            let status =
                unsafe { pctm_call_v1(model, operation, input.as_ptr(), input.len(), &mut output) };
            assert_eq!(status >= 0, success);
            assert!(!output.is_null());
            let len = if success { status } else { !status };
            // SAFETY: return exactly the pointer and length from the downcall.
            unsafe { pctm_free_v1(output, len as usize) };
        }
        // SAFETY: all calls are complete, only the test owns this handle.
        unsafe { pctm_drop_v1(model) };
    }
}
