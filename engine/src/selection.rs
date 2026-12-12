use crate::eligibility::eligible;

/// Fill the caller's bounded buffer with the first eligible occurrence of each ID.
pub fn select<T: Copy + Eq>(
    candidates: impl IntoIterator<Item = T>,
    output: &mut [T],
    excluded: impl Fn(T) -> bool,
) -> &[T] {
    let mut count = 0;
    for id in candidates {
        if count == output.len() {
            break;
        }
        if eligible(excluded(id), output[..count].contains(&id)) {
            output[count] = id;
            count += 1;
        }
    }
    &output[..count]
}
