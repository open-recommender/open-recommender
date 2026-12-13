# /// script
# requires-python = ">=3.10,<3.11"
# dependencies = ["numpy==1.26.4","pandas==2.3.3","scipy==1.12.0","rectools==0.13.0"]
# ///
"""Replay the last day of a weekly fit, updating history after each prediction."""

import argparse
import hashlib
import json
import math
import subprocess
import sys
from collections import Counter
from dataclasses import dataclass, replace
from itertools import islice
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory

import numpy as np
import pandas as pd
from evaluate import CUTOFF, DAY, digest, read_watches
from pctm import check_source, check_top_ten, compare, frame

HOUR = DAY // 24
RETENTION = 28 * DAY


@dataclass
class Request:
    history: list[int]
    target: int
    popular: list[int]


def requests(watches, start):
    past = watches[(watches.time_ms >= start - RETENTION) & (watches.time_ms < start)]
    histories = past.groupby("user_id").video_id.agg(list).to_dict()
    result = []
    active = set()
    for tick in range(start, start + DAY, HOUR):
        recent = watches[(watches.time_ms >= tick - 7 * DAY) & (watches.time_ms < tick)]
        counts = Counter(recent.video_id)
        popular = sorted(counts, key=lambda item: (-counts[item], digest(item)))
        hour = watches[(watches.time_ms >= tick) & (watches.time_ms < tick + HOUR)]
        for user, target in hour[["user_id", "video_id"]].itertuples(index=False, name=None):
            history = histories.setdefault(user, [])
            unseen = list(islice((i for i in popular if i not in history), 10))
            result.append(Request(history.copy(), target, unseen))
            history.append(target)
            active.add(user)
    return result, active


def live_inputs(store, queries, config):
    """Show the authors' scorer each new history without changing its frozen training data."""
    from capacity_probes.models.pctm import kernel_weights
    from capacity_probes.sequences import EvaluationSet

    ids = {item: i for i, item in enumerate(store.catalog)}
    unknown = store.num_items
    groups = np.arange(len(queries))
    targets = tuple(np.array([ids.get(q.target, -1)], dtype=np.int32) for q in queries)
    items = np.array([ids.get(i, unknown) for q in queries for i in q.history], dtype=np.int32)
    bounds = np.cumsum([0, *(len(q.history) for q in queries)])

    def evaluation(catalog, sequence, boundaries):
        current = replace(
            store, catalog=catalog, items=sequence, starts=boundaries[:-1], ends=boundaries[1:]
        )
        return EvaluationSet(current, groups, groups, targets)

    # A new video occupies its real position, so let the authors' history
    # routine assign weights before dropping its unfitted column.
    full = evaluation(np.append(store.catalog, -1), items, bounds)
    context = full.history_matrix(
        config["max_history"], lambda n: kernel_weights(config["pctm"]["kernel"], n)
    )
    known = items != unknown
    seen = evaluation(store.catalog, items[known], np.cumsum(np.r_[0, known])[bounds])
    return seen, context[:, :unknown]


def forecast(snapshot, queries, config):
    from capacity_probes.models.pctm import _recommend_pctm_rows, build_pctm
    from capacity_probes.sequences import SequenceStore

    store = SequenceStore.from_frame(frame(snapshot))
    training = snapshot.groupby("user_id").video_id.agg(list)
    histories = [list(map(str, history)) for history in training]
    returning = [q for q in queries if q.history]
    data = "".join(
        json.dumps({"history": list(map(str, q.history)), "limit": 10, "withScores": True}) + "\n"
        for q in returning
    )
    observed = compare("ml1m", histories, data)
    with TemporaryDirectory() as cache:
        model = build_pctm(store, Path(cache), config["pctm"])
        evaluation, context = live_inputs(store, returning, config)
        _, rows = _recommend_pctm_rows(model, evaluation, context)
    expected = check_top_ten("ml1m", evaluation.users, rows, observed)
    rankings = iter(expected.tolist())
    return [next(rankings) if q.history else q.popular for q in queries]


def measure(queries, rankings):
    hits = 0
    dcg = 0.0
    ordered = hashlib.sha256()
    for query, items in zip(queries, rankings, strict=True):
        if len(items) != 10 or len(set(items)) != 10 or set(query.history).intersection(items):
            raise ValueError("Expected ten distinct unseen videos")
        ordered.update((json.dumps(list(map(str, items)), separators=(",", ":")) + "\n").encode())
        if query.target in items:
            hits += 1
            dcg += 1 / math.log2(items.index(query.target) + 2)
    return {"hits": hits, "ndcg": round(dcg / len(queries), 10), "listsSha256": ordered.hexdigest()}


def check_api(watches, start, fit, queries, rankings):
    events = watches[watches.time_ms < start + DAY][["time_ms", "user_id", "video_id"]]
    responses = subprocess.check_output(  # noqa: S603 - fixed local script
        [which("node") or "/usr/bin/node", "benchmarks/replay.ts", str(start), str(fit)],
        input=events.to_csv(index=False, header=False),
        text=True,
    )
    for query, expected, line in zip(queries, rankings, responses.splitlines(), strict=True):
        result = json.loads(line)
        strategy = "personalized" if query.history else "popular"
        if result["strategy"] != strategy or result["items"] != list(map(str, expected)):
            raise ValueError("API diverged from the ordered reference lists")
    print(f"API matched {len(queries)} predictions at model age {(start - fit) // DAY}", flush=True)


def synthetic(config):
    """Exercise the live adapter and hour boundaries without downloading watch data."""
    fixture = json.loads(Path(__file__).with_name("pctm-fixture.json").read_text())
    events = [
        (user, int(item), 2 * HOUR + tick)
        for user, history in enumerate(fixture["histories"])
        for tick, item in enumerate(history)
    ]
    start = 7 * DAY
    events.extend([(0, 99, start), (9, 99, start + 1), (0, 99, start + 2), (9, 3, start + HOUR)])
    events.append((10, 4, start + HOUR + 1))
    watches = pd.DataFrame(events, columns=["user_id", "video_id", "time_ms"]).sort_values(
        ["time_ms", "user_id"]
    )
    queries, active = requests(watches, start)
    history = list(map(int, fixture["histories"][0]))
    if active != {0, 9, 10} or [q.history for q in queries] != [
        history,
        [],
        [*history, 99],
        [99],
        [],
    ]:
        raise ValueError("Each prediction must see exactly the preceding watches")
    if 99 in queries[1].popular or 99 not in queries[4].popular:
        raise ValueError("Popularity must refresh on the hour")
    queries.append(Request([13] + [1, 2, 99, 3] * 50, 12, []))
    rankings = forecast(watches[watches.time_ms < start], queries, config)
    if list(map(str, rankings[0])) != fixture["expected"]["ml1m"]:
        raise ValueError("Replay changed the reference ranking")
    measure(queries, rankings)
    # The last query exercises the cutoff directly without a corresponding watch.
    check_api(watches, start, start - 6 * DAY, queries[:-1], rankings[:-1])


def replay(watches, config, *, api=False):
    watches = watches.sort_values(["time_ms", "user_id"])
    if watches.time_ms.min() < CUTOFF - 14 * DAY:
        raise ValueError("Replay window could expire an earlier watch during the day")
    days = {}
    viewers = set()
    for date, offset in [("2022-04-28", 6), ("2022-05-01", 9), ("2022-05-05", 13)]:
        start = CUTOFF + offset * DAY
        queries, active = requests(watches, start)
        viewers.update(active)
        day = {
            "requests": len(queries),
            "viewers": len(active),
            "cold": sum(not q.history for q in queries),
            "repeats": sum(q.target in q.history for q in queries),
            "popular": measure(queries, [q.popular for q in queries]),
        }
        for label, age in [("fresh", 0), ("sixDays", 6)]:
            end = start - age * DAY
            snapshot = watches[(watches.time_ms >= end - RETENTION) & (watches.time_ms < end)]
            known = set(snapshot.video_id)
            rankings = forecast(snapshot, queries, config)
            if api:
                check_api(watches, start, end, queries, rankings)
            day[label] = {
                "training": len(snapshot),
                "items": len(known),
                "unknown": sum(bool(q.history) and q.target not in known for q in queries),
                **measure(queries, rankings),
            }
        days[date] = day
        print(date, json.dumps(day), flush=True)
    return {"viewers": len(viewers), "days": days}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path)
    parser.add_argument("archive", type=Path, nargs="?")
    parser.add_argument(
        "--api", action="store_true", help="Also replay all events through SQLite and the API"
    )
    args = parser.parse_args()
    check_source(args.repo.resolve())
    config = json.loads((args.repo / "configs/table1.json").read_text())["datasets"]["ml1m"]
    if args.archive is None:
        synthetic(config)
        sys.exit(0)
    result = replay(read_watches(args.archive), config, api=args.api)
    if result != json.loads(Path(__file__).with_name("replay.json").read_text()):
        raise ValueError("Replay results changed. Review the daily reports.")
