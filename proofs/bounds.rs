// Import the same functions compiled into the engine. No copied implementations.
#[path = "../engine/src/bounds.rs"]
mod bounds;
#[path = "../engine/src/pctm/budget.rs"]
mod budget;
#[path = "../engine/src/prior.rs"]
mod prior;
#[path = "../engine/src/profile.rs"]
mod profile;

#[kani::proof]
fn query_bounds() {
    let n: usize = kani::any();
    assert_eq!(bounds::valid_limit(n), n != 0 && n < 51);
    assert_eq!(bounds::valid_id_len(n), n != 0 && n < 129);
}

#[kani::proof]
fn score_bits() {
    let bits: u32 = kani::any();
    let value = f32::from_bits(bits);
    let items: usize = kani::any();
    // IEEE-754 binary32 encodings, including negative zero and subnormals.
    let prior_ok = match items {
        0 => false,
        1 => bits == 0 || bits == 0x8000_0000,
        _ => (0x8000_0001..0xff80_0000).contains(&bits),
    };
    assert_eq!(bounds::valid_log_prior(items, value), prior_ok);
    assert_eq!(
        bounds::valid_evidence(value),
        (1..0x7f80_0000).contains(&bits)
    );
}

#[kani::proof]
fn encode_budget() {
    let size: usize = kani::any();
    let id: usize = kani::any();
    let edges: usize = kani::any();
    let total = size as u128 + 9 + id as u128 + 8 * edges as u128;
    let limit: usize = kani::any();
    let result = budget::append_row(limit, size, id, edges);
    assert_eq!(result.is_some(), total <= limit as u128);
    if let Some(bytes) = result {
        assert_eq!(bytes as u128, total);
    }
}

#[kani::proof]
fn decode_budget() {
    let bytes: usize = kani::any();
    let remaining: usize = kani::any();
    let edges: usize = kani::any();
    let items: usize = kani::any();
    let needed = 10 * remaining as u128 + 8 * edges as u128;
    assert_eq!(
        budget::row_fits(bytes, remaining, edges, items),
        edges <= items && needed <= bytes as u128
    );
}

#[kani::proof]
fn profile_contract() {
    use profile::Profile;
    let tag: u8 = kani::any();
    let decoded = Profile::from_tag(tag);
    let (profile, tau, popularity, history): (Profile, f32, f32, usize) = match tag {
        0 => (Profile::Ml1m, 150.0, -0.4, 200),
        1 => (Profile::Ml20m, 225.0, -0.5, 200),
        2 => (Profile::Beauty, 11250.0, -0.04, 50),
        3 => (Profile::Sports, 15000.0, 0.0, 50),
        4 => (Profile::Toys, 15000.0, 0.0, 50),
        _ => {
            assert!(decoded.is_none());
            return;
        }
    };
    assert_eq!(decoded, Some(profile));
    assert_eq!(profile.tag(), tag);
    assert_eq!(profile.tau().to_bits(), tau.to_bits());
    assert_eq!(profile.popularity().to_bits(), popularity.to_bits());
    assert_eq!(profile.max_history(), history);

    let len: usize = kani::any();
    let (head, tail) = profile.weight_segments(len);
    let max_head = match tag {
        2 => 50,
        3 => 10,
        _ => 7,
    };
    assert_eq!(head + tail, len.min(history));
    assert_eq!(head, len.min(max_head));
    assert_eq!(tail > 0, len > max_head && tag != 2);
    assert!(head <= 50 && tail <= 193);
}

#[path = "../engine/src/sampling.rs"]
mod sampling;

#[kani::proof]
fn nonzero_sampler() {
    let state: u32 = kani::any();
    kani::assume(state != 0);
    assert_ne!(sampling::next_state(state), 0);
}

#[kani::proof]
fn sampler_injective() {
    let x: u32 = kani::any();
    let y: u32 = kani::any();
    kani::assume(x != y);
    assert_ne!(sampling::next_state(x), sampling::next_state(y));
}

#[kani::proof]
fn sampler_slots() {
    let state: u32 = kani::any();
    kani::assume(state != 0);
    check_slots(state, 1);
    check_slots(state, 2);
    check_slots(state, 31);
    check_slots(state, 10_000);
    check_slots(state, 0x8000_0000);
    check_slots(state, u32::MAX);
}

fn check_slots(state: u32, size: u32) {
    let ceiling = sampling::cutoff(size);
    match sampling::accepted_index(state, size, ceiling) {
        Some(index) => {
            assert!(state <= ceiling);
            assert!(index < size);
            assert_eq!(index, (state - 1) % size);
        }
        None => assert!(state > ceiling),
    }
}

#[path = "../engine/src/pctm/serving/retention.rs"]
mod retention;

#[kani::proof]
#[kani::unwind(6)]
fn row_cleanup() {
    let before: [Option<u8>; 4] = kani::any();
    let ids: [usize; 3] = kani::any();
    kani::assume(ids[0] < 4 && ids[1] < 4 && ids[2] < 4);
    let resident: bool = kani::any();
    let success: bool = kani::any();
    let mut after = before;
    retention::finish(&mut after, ids.iter().copied(), resident, success);
    for i in 0..4 {
        let touched = i == ids[0] || i == ids[1] || i == ids[2];
        if !touched || (success && resident) {
            assert_eq!(after[i], before[i]);
        } else {
            assert!(after[i].is_none());
        }
    }
}

#[kani::proof]
#[kani::unwind(10)]
fn profile_names() {
    let bytes: [u8; 7] = kani::any();
    let len: usize = kani::any();
    kani::assume(len <= bytes.len());
    for byte in bytes.iter() {
        kani::assume(*byte < 128);
    }
    let name = std::str::from_utf8(&bytes[..len]).unwrap();
    let actual = name
        .parse::<profile::Profile>()
        .ok()
        .map(profile::Profile::tag);
    let names = ["ml1m", "ml20m", "beauty", "sports", "toys"];
    let expected = names.iter().position(|s| *s == name);
    assert_eq!(actual.map(usize::from), expected);
}

#[kani::proof]
#[kani::unwind(6)]
fn id_boundary() {
    let len: usize = kani::any();
    kani::assume(len <= 129);
    let id = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    assert_eq!(
        bounds::validate_id(&id[..len]).is_ok(),
        len != 0 && len < 129
    );
}

#[path = "../engine/src/kernel/reduction.rs"]
mod reduction;

#[kani::proof]
#[kani::unwind(12)]
fn reduction_basis() {
    let active: usize = kani::any();
    kani::assume(active < 9);
    let mut weights = [0.0_f32; 9];
    weights[active] = 1.0;
    assert_eq!(reduction::weight_sum(&weights).to_bits(), 1.0_f32.to_bits());
    let before = weights;
    reduction::normalize(&mut weights);
    for i in 0..9 {
        assert_eq!(weights[i].to_bits(), before[i].to_bits());
    }
}

#[kani::proof]
#[kani::unwind(6)]
fn sparse_budget() {
    let items: usize = kani::any();
    let single: bool = kani::any();
    let rows: [usize; 4] = kani::any();
    let count: usize = kani::any();
    kani::assume(count <= rows.len());
    let mut total = 0_u128;
    for i in 0..count {
        total += rows[i] as u128;
    }
    assert_eq!(
        budget::sparse_edges(items, single, rows[..count].iter().copied()).map(|n| n as u128),
        (total < (if single { items >> 5 } else { items >> 2 }) as u128).then_some(total)
    );
}
