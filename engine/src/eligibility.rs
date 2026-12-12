/// Never admit a watched, blocked, or previously selected item.
#[must_use]
pub fn eligible(excluded: bool, duplicate: bool) -> bool {
    !excluded && !duplicate
}
