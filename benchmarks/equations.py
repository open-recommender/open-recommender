"""Dense, double-precision check of the paper's PCTM equations on a small catalogue."""

import numpy as np

ITEMS = 51
LIMIT = ITEMS - 1


def synthetic_histories():
    # Leave item 50 unseen for every query. Vary the number of distinct watches
    # so that some limits exhaust the catalogue and others cut through ties.
    viewers = []
    for length in range(1, 202):
        distinct = (length - 1) % LIMIT + 1
        viewers.append([(length * 3 + 17 * (i % distinct)) % LIMIT for i in range(length)])
    training = [*viewers, [50], [49, 49, 1, 3, 34, 9, 2, 2], [5, 14, 4, 23, 11, 12, 8, 12]]
    return training, viewers


def posterior(histories, spec, tau):
    kind, window, exponent = spec.split(":")
    if kind not in ("inv", "exp"):
        raise ValueError(f"Unknown counts {spec}")
    counts = np.zeros((ITEMS, ITEMS))
    for history in histories:
        for j, source in enumerate(history):
            for d, target in enumerate(history[j + 1 : j + 1 + int(window)], start=1):
                counts[source, target] += (
                    d ** (-float(exponent)) if kind == "inv" else float(exponent) ** (d - 1)
                )
    total = counts.sum(axis=1) + tau
    prob = (counts + tau / ITEMS) / total[:, None]
    np.testing.assert_allclose(prob.sum(axis=1), 1, rtol=0, atol=1e-13)
    return np.log(prob), np.log(tau / ITEMS / total), np.log1p(ITEMS * counts / tau)


def weights(length, spec):
    kind, *values = spec.split(":")
    if kind not in ("exp", "tail"):
        raise ValueError(f"Unknown kernel {spec}")
    width = int(values[0]) if kind == "tail" else length
    recent = [float(values[-1]) ** i for i in range(min(length, width))]
    mass = float(values[1]) if length > width else 1
    result = [mass * x / sum(recent) for x in recent]
    if length > width:
        result.extend([(1 - mass) / (length - width)] * (length - width))
    np.testing.assert_allclose(sum(result), 1, rtol=0, atol=1e-13)
    return np.asarray(result)


def check_equations(training, viewers, config, rankings):
    """Compare (1)-(3) with Algorithm 2 for all items, then check the returned order."""
    cfg = config["pctm"]
    log_prob, common, evidence = posterior(training, cfg["counts"], cfg["tau"])
    counts = np.bincount([item for history in training for item in history])
    popularity = cfg["pop_boost"] * np.log((counts + 1) / (counts.sum() + ITEMS))
    for history, row in zip(viewers, rankings, strict=True):
        recent = history[-config["max_history"] :][::-1]
        w = weights(len(recent), cfg["kernel"])
        full = w @ log_prob[recent] + popularity
        reduced = w @ evidence[recent] + popularity
        np.testing.assert_allclose(full - w @ common[recent], reduced, rtol=0, atol=1e-12)
        ids = [int(item) for item, _ in row]
        if len(set(ids)) != len(ids) or set(ids) != set(range(ITEMS)) - set(history):
            raise ValueError(f"Incorrect candidate set at length {len(history)}")
        if (np.diff(full[ids]) > 0).any():
            raise ValueError(f"Equation 3 rank reversal at length {len(history)}")
