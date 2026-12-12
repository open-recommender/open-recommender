# /// script
# requires-python = ">=3.10,<3.11"
# dependencies = ["numpy==1.26.4","pandas==2.3.3","scipy==1.12.0"]
# ///
"""Replay every eligible next watch, refreshing only viewer state within each day."""

import json
import math
import sys
from collections import Counter
from itertools import islice
from pathlib import Path

from evaluate import CUTOFF, DAY, compare_engines, digest, read_watches


def score(snapshot, popular, samples):
    training = {
        "histories": snapshot.groupby("user_id").video_id.agg(list).tolist(),
        "popular": popular,
        "width": 100,
        "minSupport": 1,
    }
    report = compare_engines(map(json.dumps, [training, *samples]), replay=True)
    if report["compared"] != len(samples):
        raise RuntimeError("Incomplete ranking comparison")
    return report


def replay(watches, start):
    past = watches[watches.time_ms < start]
    today = watches[(watches.time_ms >= start) & (watches.time_ms < start + DAY)]
    histories = past.groupby("user_id").video_id.agg(list).to_dict()
    counts = Counter(past[past.time_ms >= start - 7 * DAY].video_id)
    popular = sorted(counts, key=lambda item: (-counts[item], digest(item)))
    known = set(past.video_id)
    samples = []
    users = set()
    active = set()
    totals = Counter(events=len(today))
    for user, target in today[["user_id", "video_id"]].itertuples(index=False, name=None):
        history = histories.setdefault(user, [])
        if not history:
            totals["cold"] += 1
        elif target not in known:
            totals["unknown"] += 1
        elif target in history:
            totals["repeat"] += 1
        else:
            users.add(user)
            totals["updated"] += user in active
            samples.append((history.copy(), [target]))
            unseen = list(islice((i for i in popular if i not in history), 10))
            if target in unseen:
                totals["pop_hits"] += 1
                totals["pop_dcg"] += 1 / math.log2(unseen.index(target) + 2)
        history.append(target)
        active.add(user)
    totals["evaluated"] = len(samples)
    if totals["cold"] + totals["unknown"] + totals["repeat"] + len(samples) != len(today):
        raise RuntimeError("Unaccounted watches")
    for label, age in [("fresh", 0), ("stale", 6)]:
        end = start - age * DAY
        snapshot = past[(past.time_ms >= end - 14 * DAY) & (past.time_ms < end)]
        totals[label + "_watches"] = len(snapshot)
        result = score(snapshot, popular, samples)
        for key in ("hits", "dcg", "personalized"):
            totals[f"{label}_{key}"] = result[key]
    return totals, users


def report(day, totals, users):
    for label in ("pop", "fresh", "stale"):
        totals[label + "_ndcg"] = totals[label + "_dcg"] / totals["evaluated"]
    totals["change"] = totals["stale_ndcg"] / totals["fresh_ndcg"] - 1
    print(json.dumps({"day": day, "users": len(users), **totals}), flush=True)


def main():
    watches = read_watches(Path(sys.argv[1]))
    watches["video_id"] = watches.video_id.astype(str)
    aggregate = Counter()
    viewers = set()
    for label, offset in [("Apr 28", 6), ("May 1", 9), ("May 5", 13)]:
        totals, users = replay(watches, CUTOFF + offset * DAY)
        aggregate.update(totals)
        viewers.update(users)
        report(label, totals, users)
    report("all", aggregate, viewers)
    expected = {
        "evaluated": 14172,
        "updated": 3477,
        "pop_hits": 811,
        "fresh_hits": 1063,
        "stale_hits": 1069,
        "pop_ndcg": 0.0283896124,
        "fresh_ndcg": 0.0379335648,
        "stale_ndcg": 0.0395736695,
    }
    if any(abs(aggregate[key] - value) > 1e-8 for key, value in expected.items()):
        raise RuntimeError("Replay results changed. Review the aggregate report.")


if __name__ == "__main__":
    main()
