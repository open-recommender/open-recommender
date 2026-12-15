/// A PCTM profile requires every row and all observed transitions.
pub fn valid_policy(pctm: bool, complete: bool, unfiltered: bool) -> bool {
    !pctm || (complete && unfiltered)
}
