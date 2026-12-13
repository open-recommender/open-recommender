# /// script
# requires-python = ">=3.10,<3.11"
# dependencies = ["numpy==1.26.4","pandas==2.3.3","scipy==1.12.0","rectools==0.13.0"]
# ///
"""Run the frozen temporal evaluation in holdout.md."""

import argparse
import json
import math
from collections import Counter, defaultdict
from itertools import chain, compress, pairwise
from pathlib import Path
from statistics import mean

import numpy as np
from evaluate import CUTOFF, DAY, SHA256, digest, read_watches, sample
from pctm import COMMIT, check_source
from replay import RETENTION, Request, forecast, measure

TEST = CUTOFF + 14 * DAY
SIZES = {"full": (0, 0), "5000": (500, 5000), "50000": (3000, 50000)}
BASELINES = ("week", "day", "last")


def split(watches, cutoff, days=3):
    """Input is ordered by viewer, then timestamp. Keep the first target even on a miss."""
    train = watches[(watches.time_ms > cutoff - RETENTION) & (watches.time_ms < cutoff)]
    later = watches[(watches.time_ms >= cutoff) & (watches.time_ms < cutoff + days * DAY)]
    return train, later.drop_duplicates("user_id")


def samples(train, size):
    items, budget = SIZES[size]
    if budget == 0:
        yield None, train
    else:
        for seed in (42, 73, 123):
            yield seed, sample(train, items, budget, seed)


def ordered(counts):
    return sorted(counts, key=lambda item: (-counts[item], digest(item)))


def top(history, *orders):
    seen = set(history)
    result = []
    for item in chain.from_iterable(orders):
        if item not in seen:
            seen.add(item)
            result.append(item)
            if len(result) == 10:
                break
    return result


def popularity(train, since):
    return ordered(Counter(train[train.time_ms > since].video_id))


def requests(train, first, cutoff):
    week = popularity(train, cutoff - 7 * DAY)
    histories = train.groupby("user_id").video_id.agg(list).to_dict()
    queries = []
    for user, target in first[["user_id", "video_id"]].itertuples(index=False, name=None):
        history = histories.get(user, [])
        queries.append(Request(history, target, top(history, week)))
    return queries


def baselines(train, queries, cutoff):
    daily = popularity(train, cutoff - DAY)
    pairs = defaultdict(Counter)
    for _, history in train.groupby("user_id").video_id:
        for source, target in pairwise(history):
            pairs[source][target] += 1
    after = {source: ordered(counts) for source, counts in pairs.items()}
    return {
        "week": [q.popular for q in queries],
        "day": [top(q.history, daily) for q in queries],
        "last": [top(q.history, after.get(q.history[-1], []), q.popular) for q in queries],
    }


def exclude(query, catalog):
    if not query.history:
        return "cold"
    if query.target not in catalog:
        return "unknown"
    if query.target in query.history:
        return "repeat"
    return None


def dcg(queries, rankings):
    return np.array(
        [
            1 / math.log2(items.index(q.target) + 2) if q.target in items else 0.0
            for q, items in zip(queries, rankings, strict=True)
        ]
    )


def validation(watches):
    cutoff = TEST - 3 * DAY
    train, first = split(watches, cutoff)
    decisions = {}
    for size in SIZES:
        scores = {name: [] for name in BASELINES}
        for _, data in samples(train, size):
            catalog = set(data.video_id)
            eligible = [q for q in requests(data, first, cutoff) if not exclude(q, catalog)]
            if not eligible:
                raise ValueError("No validation viewers")
            for name, rankings in baselines(data, eligible, cutoff).items():
                scores[name].append(float(dcg(eligible, rankings).mean()))
        averages = {name: mean(values) for name, values in scores.items()}
        decisions[size] = {"baseline": max(BASELINES, key=averages.get), "ndcg": averages}
    return decisions


def interval(delta):
    rng = np.random.default_rng(422)
    draws = [rng.choice(delta, len(delta)).mean() for _ in range(2000)]
    return np.quantile(draws, [0.025, 0.975]).tolist()


def paired(scores, baseline):
    ref = float(baseline.mean())
    gain = float(scores.mean()) / ref - 1 if ref > 0 else None
    bounds = interval(scores - baseline)
    return {
        "relativeGain": gain,
        "difference95": bounds,
        "passes": gain is not None and gain >= 0.05 and bounds[0] > 0,
    }


def metrics(scores, rankings, size):
    unique = len(set(chain.from_iterable(rankings)))
    return {
        "hits": int((scores > 0).sum()),
        "hit": float((scores > 0).mean()),
        "ndcg": float(scores.mean()),
        "unique": unique,
        "coverage": unique / size,
        "empty": sum(not items for items in rankings),
    }


def selected(queries, rankings, mask):
    group = list(compress(queries, mask))
    if not group:
        raise ValueError("No viewers left after filtering")
    return group, list(compress(rankings, mask))


def cohort(queries, predictions, catalog):
    return metrics(dcg(queries, predictions), predictions, len(catalog))


def quality(train, first, config, baseline):
    catalog = set(train.video_id)
    queries = requests(train, first, TEST)
    reasons = [exclude(q, catalog) for q in queries]
    returning = [bool(q.history) for q in queries]
    predictions = forecast(train, queries, config)
    cold = [not active for active in returning]
    cold_rows = None
    if any(cold):
        newcomers, popular = selected(queries, predictions, cold)
        if popular != [q.popular for q in newcomers]:
            raise ValueError("Cold viewers must use seven-day popularity")
        cold_rows = cohort(newcomers, popular, catalog)
    warm, personalized = selected(queries, predictions, returning)
    personal = measure(warm, personalized)
    eligible, scored = selected(queries, predictions, [r is None for r in reasons])
    counts = Counter(reasons)
    reference = baselines(train, eligible, TEST)
    scores = dcg(eligible, scored)
    simple = {name: dcg(eligible, rows) for name, rows in reference.items()}
    lengths = np.array([len(q.history) for q in eligible])
    groups = {
        "1-5": lengths <= 5,
        "6-20": (lengths > 5) & (lengths <= 20),
        "21+": lengths > 20,
    }
    return {
        "events": len(train),
        "viewers": train.user_id.nunique(),
        "items": len(catalog),
        "requests": len(first),
        "eligible": len(eligible),
        "excluded": {name: counts[name] for name in ("cold", "unknown", "repeat")},
        "allTargetsOutsideCatalog": sum(q.target not in catalog for q in queries),
        "personalized": sum(returning),
        "popular": counts["cold"],
        "coldResults": cold_rows,
        "returningResults": cohort(warm, personalized, catalog),
        "personalizedListsSha256": personal["listsSha256"],
        "allRequests": cohort(queries, predictions, catalog),
        "historyMedianP95Max": np.quantile(lengths, [0.5, 0.95, 1]).tolist(),
        "history": {
            name: {
                "eligible": int(mask.sum()),
                "ndcg": float(scores[mask].mean()),
                "baseline": float(simple[baseline][mask].mean()),
            }
            for name, mask in groups.items()
            if mask.any()
        },
        "pctm": {
            **metrics(scores, scored, len(catalog)),
            "listsSha256": measure(eligible, scored)["listsSha256"],
        },
        "baselines": {
            name: metrics(simple[name], rows, len(catalog)) for name, rows in reference.items()
        },
        **paired(scores, simple[baseline]),
    }


def matched_training(current, older):
    """Take matching per-viewer suffixes without changing the serving history."""
    left = current.groupby("user_id").size()
    right = older.groupby("user_id").size()
    keep = np.minimum(left, right).dropna().astype(int)

    def suffix(data):
        rank = data.groupby("user_id").cumcount(ascending=False)
        result = data[rank < data.user_id.map(keep)]
        if not result.groupby("user_id").size().equals(keep):
            raise ValueError("Training volume changed within a viewer")
        return result

    return suffix(current), suffix(older)


def compare_age(watches, config):
    days = []
    by_viewer = defaultdict(list)
    for day in range(3):
        cutoff = TEST + day * DAY
        train, first = split(watches, cutoff, 1)
        previous, _ = split(watches, cutoff - 6 * DAY, 1)
        fresh, older = matched_training(train, previous)
        queries = requests(train, first, cutoff)
        info = {
            "dayOfMay": 6 + day,
            "requests": len(first),
            "cold": sum(not q.history for q in queries),
            "trainingPerFit": len(fresh),
            "trainingViewers": fresh.user_id.nunique(),
        }
        values = []
        for name, rows in [("fresh", fresh), ("sixDays", older)]:
            rankings = forecast(rows, queries, config)
            catalog = set(rows.video_id)
            info[name] = {
                "items": len(catalog),
                "unfitted": sum(q.target not in catalog and bool(q.history) for q in queries),
                **measure(queries, rankings),
            }
            values.append(dcg(queries, rankings))
        for user, pair in zip(first.user_id, zip(*values, strict=True), strict=True):
            by_viewer[user].append(pair)
        days.append(info)
        print("Matched training", info, flush=True)
    fresh_scores, old_scores = np.array(
        [np.mean(by_viewer[user], axis=0) for user in sorted(by_viewer)]
    ).T
    return {
        "days": days,
        "viewers": len(by_viewer),
        "fresh": float(fresh_scores.mean()),
        "sixDays": float(old_scores.mean()),
        "sixDaysMinusFresh95": interval(old_scores - fresh_scores),
    }


def run(watches, config):
    decisions = validation(watches[watches.time_ms < TEST])
    if [decisions[size]["baseline"] for size in SIZES] != ["day", "week", "week"]:
        raise ValueError("Validation selection changed")
    train, first = split(watches, TEST)
    results = {}
    for size in SIZES:
        rows = []
        for seed, data in samples(train, size):
            outcome = quality(data, first, config, decisions[size]["baseline"])
            rows.append({"seed": seed, **outcome})
            print(size, seed, outcome["eligible"], outcome["difference95"], flush=True)
        results[size] = rows
    return {
        "commit": COMMIT,
        "inputSha256": SHA256,
        "validation": decisions,
        "test": results,
        "age": compare_age(watches, config),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path)
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    check_source(args.repo.resolve())
    settings = json.loads((args.repo / "configs/table1.json").read_text())["datasets"]
    report = run(read_watches(args.archive), settings["ml1m"])
    if report != json.loads(Path(__file__).with_suffix(".json").read_text()):
        raise ValueError("Temporal holdout results changed")
