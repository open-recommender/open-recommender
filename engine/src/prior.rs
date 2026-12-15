/// A singleton needs exactly zero, a larger catalogue a finite negative value.
pub fn valid_prior(singleton: bool, zero: bool, finite_negative: bool) -> bool {
    singleton == zero && singleton != finite_negative
}
