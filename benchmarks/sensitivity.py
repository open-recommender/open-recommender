# /// script
# requires-python = ">=3.10,<3.11"
# dependencies = ["numpy==1.26.4","pandas==2.3.3","scipy==1.12.0"]
# ///
"""Explore serving limits strictly inside the original training period."""

import json
import math
import sys
from collections import Counter
from pathlib import Path
from statistics import mean

import numpy as np
from evaluate import (
    CUTOFF,
    DAY,
    compare,
    digest,
    prepare,
    rank,
    rank_with_counts,
    read,
    sample,
    transitions,
)

SEEDS = (42, 73, 123)
BASELINES = ("week", "day", "last")


def quality(samples, predictions, size):
    scores = np.array(
        [
            1 / math.log2(out.index(target) + 2) if target in out else 0.0
            for (_, target), out in zip(samples, predictions, strict=True)
        ]
    )
    return scores, {
        "ndcg": float(scores.mean()),
        "hit": float((scores > 0).mean()),
        "coverage": len(set().union(*predictions)) / size,
    }


def by_history(samples, scores, baseline):
    lengths = np.array([len(h) for h, _ in samples])
    groups = {"1-5": lengths <= 5, "6-20": (lengths > 5) & (lengths <= 20), "21+": lengths > 20}
    return {
        label: {
            "eligible": int(mask.sum()),
            "ndcg": float(scores[mask].mean()),
            "baseline": float(baseline[mask].mean()),
        }
        for label, mask in groups.items()
        if mask.any()
    }


def serving(first, histories, ix, week, model):
    # Fallback counts include users without history and targets outside the sample.
    counts = Counter()
    for user, video in first[["user_id", "video_id"]].itertuples(index=False, name=None):
        history = histories.get(user, [])
        out, personal = rank_with_counts(history, week, model, 20)
        counts["empty"] += not out
        counts["popularOnly"] += personal == 0
        counts["mixed"] += 0 < personal < len(out)
        if not history and video in ix:
            counts["coldKnown"] += 1
            counts["coldHits"] += ix[video] in out
    return counts


def experiment(watches, items, budget, seed, start, baseline=None):
    past = watches[watches.time_ms < start]
    train = sample(past, items, budget, seed)
    first = watches[(watches.time_ms >= start) & (watches.time_ms < start + 3 * DAY)]
    first = first.drop_duplicates("user_id")
    catalog = sorted(map(int, train.video_id.unique()), key=digest)
    ix = {item: i for i, item in enumerate(catalog)}
    histories, week, daily, samples, excluded = prepare(train, first, ix, start)
    if not samples or len(samples) + sum(excluded.values()) != len(first):
        raise RuntimeError("Invalid validation split")
    last, capped, full = transitions(train, ix, False)
    result = {
        "seed": seed,
        "watches": len(train),
        "viewers": len(histories),
        "items": len(ix),
        "requests": len(first),
        "newTargets": int((~first.video_id.isin(past.video_id)).sum()),
        "eligible": len(samples),
        "excluded": excluded,
        "historyMedianP95Max": np.quantile([len(h) for h, _ in samples], [0.5, 0.95, 1]).tolist(),
    }
    scores = {}
    for name in BASELINES:
        order = daily if name == "day" else week
        predictions = [rank(h, order, last if name == "last" else None, 1) for h, _ in samples]
        scores[name], result[name] = quality(samples, predictions, len(ix))
    if baseline is None:
        return result

    result["serving20x100"] = serving(first, histories, ix, week, capped)
    draws = np.random.default_rng(seed).integers(len(samples), size=(2000, len(samples)))
    reference = scores[baseline]
    for window in (5, 20, 50):
        for width in (0, 32, 64, 100):
            model = [row[:width] for row in full] if width else full
            predictions = [rank(h, week, model, window) for h, _ in samples]
            values, metrics = quality(samples, predictions, len(ix))
            if not width:
                unbounded = metrics["ndcg"]
            metrics["capChange"] = metrics["ndcg"] / unbounded - 1
            metrics["lift"] = metrics["ndcg"] / result[baseline]["ndcg"] - 1
            delta = (values - reference)[draws].mean(axis=1)
            metrics["interval"] = np.quantile(delta, [0.025, 0.975]).tolist()
            if window == 20:
                check = compare(histories, week, catalog, samples, predictions, 1, width)
                if check["mismatches"] or check["compared"] != len(samples):
                    raise RuntimeError("Engine rankings differ from reference")
                metrics["engines"] = check
                if width == 100:
                    result["historyGroups"] = by_history(samples, values, reference)
            result[f"{window}x{width or 'all'}"] = metrics
    return result


def summarize(rows):
    summary = {}
    for name, value in rows[0].items():
        if not isinstance(value, dict) or "ndcg" not in value:
            continue
        metrics = [row[name] for row in rows]
        summary[name] = {key: mean(m[key] for m in metrics) for key in ("ndcg", "hit", "coverage")}
        if "capChange" in value:
            summary[name]["worstCapChange"] = min(m["capChange"] for m in metrics)
            summary[name]["passingSeeds"] = sum(
                m["lift"] >= 0.05 and m["interval"][0] > 0 and m["capChange"] >= -0.02
                for m in metrics
            )
    return summary


def main():
    watches, _ = read(Path(sys.argv[1]))
    if watches.time_ms.max() >= CUTOFF:
        raise RuntimeError("Post-cutoff event in sensitivity data")
    report = []
    for items, budget in [(500, 5000), (3000, 50000)]:
        earlier = [experiment(watches, items, budget, seed, CUTOFF - 6 * DAY) for seed in SEEDS]
        means = {name: mean(row[name]["ndcg"] for row in earlier) for name in BASELINES}
        baseline = max(BASELINES, key=means.get)
        grid = [
            experiment(watches, items, budget, seed, CUTOFF - 3 * DAY, baseline) for seed in SEEDS
        ]
        report.append(
            {
                "budget": budget,
                "earlier": earlier,
                "baseline": baseline,
                "grid": grid,
                "summary": summarize(grid),
            }
        )
    target = Path("benchmarks/dist/sensitivity.json")
    target.parent.mkdir(exist_ok=True)
    target.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    main()
