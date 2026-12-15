//! Nonnegative log1p with the rounding order of the Linux PCTM reference.
//! Adapted from Sun's `s_log1pf`, as shipped in glibc 2.35.
//
// Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
//
// Developed at SunPro, a Sun Microsystems, Inc. business.
// Permission to use, copy, modify, and distribute this
// software is freely granted, provided that this notice
// is preserved.

// Split ln(2) so the exponent times the high part is exact.
const HIGH: f32 = f32::from_bits(0x3f31_7180);
const LOW: f32 = f32::from_bits(0x3717_f7d1);

pub(super) fn log_evidence(x: f32) -> f32 {
    debug_assert!(x >= 0.0 && x.is_finite());
    let (exponent, f, correction) = reduce(x);
    let half_square = 0.5 * f * f;
    let ratio = f / (2.0 + f);
    let z = ratio * ratio;
    // Horner evaluation of the odd log series correction in z = ratio².
    let polynomial = [
        0x3e17_8897,
        0x3e1c_d04f,
        0x3e3a_3325,
        0x3e63_8e29,
        0x3e92_4925,
        0x3ecc_cccd,
        0x3f2a_aaab,
    ]
    .into_iter()
    .fold(0.0, |p, bits| z * (p + f32::from_bits(bits)));
    let tail = ratio * (half_square + polynomial);
    // The reference omits the rounding correction in the central interval.
    if exponent == 0.0 {
        return f - (half_square - tail);
    }
    let residual = tail + (exponent * LOW + correction);
    exponent * HIGH - ((half_square - residual) - f)
}

// Write 1+x as 2^k (1+f) with 1+f near one. Recover the low bits
// lost in the addition before evaluating the logarithm.
fn reduce(x: f32) -> (f32, f32, f32) {
    if x < f32::from_bits(0x3ed4_13d7) {
        return (0.0, x, 0.0);
    }
    let y = 1.0 + x;
    let error = if x >= f32::from_bits(0x5a00_0000) {
        0.0
    } else if y >= 2.0 {
        1.0 - (y - x)
    } else {
        x - (y - 1.0)
    };
    let (mantissa, exponent) = libm::frexpf(y);
    let (scaled, power) = if mantissa < f32::from_bits(0x3f35_04f7) {
        (2.0 * mantissa, exponent - 1)
    } else {
        (mantissa, exponent)
    };
    #[expect(clippy::cast_precision_loss, reason = "binary32 exponent fits exactly")]
    let k = power as f32;
    (k, scaled - 1.0, error / y)
}

#[test]
fn matches_numpy_on_linux_for_near_ties_and_range_boundaries() {
    // NumPy 1.26.4, float32, Linux x86-64. Keep both sides as exact bits.
    for (input, output) in [
        (0, 0),
        (0x3dc3_2e3d, 0x3dba_6e80),
        (0x3e8f_5c29, 0x3e7c_c8e4),
        (0x3ed4_13d7, 0x3eb1_7220),
        (0x3ed4_13da, 0x3eb1_7220),
        (0x400b_4e61, 0x3f93_f23d),
        (0x40a8_1b4f, 0x3fea_a380),
    ] {
        assert_eq!(log_evidence(f32::from_bits(input)).to_bits(), output);
    }
}

/// Exercise every nonnegative finite binary32 input in a release build.
/// The host f64 log1p is a numerical cross-check, not an exact real oracle.
#[test]
#[ignore = "full binary32 sweep runs in the formal workflow"]
#[expect(
    clippy::cast_possible_truncation,
    reason = "round the host f64 reference to binary32"
)]
fn exhaustive_log_evidence() {
    let mut worst = 0;
    for bits in (0..0x7f80_0000).chain([0x8000_0000]) {
        let x = f32::from_bits(bits);
        let (power, reduced, correction) = reduce(x);
        assert!((0.0..=128.0).contains(&power));
        assert!((-0.3..=0.42).contains(&reduced));
        assert!(correction.abs() <= f32::EPSILON);
        let actual = log_evidence(x);
        assert!(actual.is_finite() && actual >= 0.0, "input {bits:#x}");
        if x == 0.0 {
            assert_eq!(actual.abs().to_bits(), 0);
        } else {
            assert!(actual > 0.0, "input {bits:#x}");
            let reference = f64::from(x).ln_1p() as f32;
            let distance = actual.to_bits().abs_diff(reference.to_bits());
            assert!(distance <= 1, "input {bits:#x} differs by {distance} steps");
            worst = worst.max(distance);
        }
    }
    println!("Checked 2,139,095,041 inputs. Maximum distance {worst} binary32 steps.");
}
