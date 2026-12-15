"""Compare embedded PCTM and popularity on a global MovieLens 100K temporal split."""

import argparse
import hashlib
import json
import math
import platform
import struct
import subprocess
import sys
from collections import Counter, defaultdict
from contextlib import redirect_stdout
from datetime import datetime, timezone
from itertools import pairwise
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from zipfile import ZipFile

SHA256 = "50d2a982c66986937beb9ffb3aa76efe955bf3d5c6b761f4e3a7cd717c6a3229"
PROFILE = "ml1m"
LIMIT = 10


def load_events(path):
    if hashlib.sha256(path.read_bytes()).hexdigest() != SHA256:
        raise ValueError("Unexpected MovieLens 100K archive SHA-256")
    with ZipFile(path) as archive, archive.open("ml-100k/u.data") as ratings:
        events = []
        for index, line in enumerate(ratings):
            user, movie, _, timestamp = map(int, line.split())
            events.append((timestamp, index, user, str(movie)))
    return sorted(events)


def split(events, cutoff):
    histories = defaultdict(list)
    first = {}
    counts = Counter()
    for timestamp, _, user, movie in events:
        if timestamp < cutoff:
            histories[user].append(movie)
            counts[movie] += 1
        else:
            first.setdefault(user, movie)
    return histories, first, counts


def run(command, data):
    output = subprocess.check_output(command, text=True, input=data)  # noqa: S603 - local engines
    return [json.loads(line) for line in output.splitlines()]


def validate(rows, queries, catalog):
    if len(rows) != len(queries):
        raise ValueError("Missing recommendation lists")
    for row, query in zip(rows, queries, strict=True):
        history = set(query)
        items = {item for item, _ in row}
        if len(row) != LIMIT or len(items) != LIMIT or items & history or items - catalog:
            raise ValueError("Invalid recommendation IDs")
        if any(not math.isfinite(score) for _, score in row):
            raise ValueError("Non-finite recommendation score")


def score_bytes(row):
    return b"".join(struct.pack("<If", int(item), score) for item, score in row)


def ranking_digest(rows):
    return hashlib.sha256(b"".join(map(score_bytes, rows))).hexdigest()


def parity(native, name, rows):
    for index, (expected, actual) in enumerate(zip(native, rows, strict=True)):
        if score_bytes(expected) != score_bytes(actual):
            raise ValueError(f"{name} differs from native IDs or float32 scores at query {index}")


def metrics(rankings, targets):
    ranks = [
        items.index(target) + 1
        for items, target in zip(rankings, targets, strict=True)
        if target in items
    ]
    return {
        "hits": len(ranks),
        "hitAt10": len(ranks) / len(targets),
        "ndcgAt10": math.fsum(1 / math.log2(rank + 1) for rank in ranks) / len(targets),
        "distinctRecommended": len({item for items in rankings for item in items}),
    }


def popularity(counts, queries):
    order = sorted(counts, key=lambda item: (-counts[item], int(item)))
    results = []
    for query in queries:
        seen = set(query)
        results.append([item for item in order if item not in seen][:LIMIT])
    return results


def next_item(training, counts, queries):
    """Rank immediate successors of the last item, filling from training popularity."""
    transitions = defaultdict(Counter)
    for history in training:
        for source, target in pairwise(history):
            transitions[source][target] += 1
    results = []
    for query in queries:
        seen = set(query)
        row = transitions[query[-1]]
        order = sorted(counts, key=lambda item: (-row[item], -counts[item], int(item)))
        results.append([item for item in order if item not in seen][:LIMIT])
    return results


def spotify_rows(repo, events, cutoff, users, first):
    import pandas as pd
    from pctm import COMMIT, check_source
    from rectools import Columns

    check_source(repo.resolve())
    from capacity_probes.models.pctm import build_pctm, recommend_pctm
    from capacity_probes.sequences import EvaluationSet, SequenceStore

    training = [
        (user, int(movie), timestamp, index)
        for timestamp, index, user, movie in events
        if timestamp < cutoff
    ]
    holdout = [(user, int(first[user]), cutoff, 0) for user in users]
    columns = [Columns.User, Columns.Item, Columns.Datetime, "_source_order"]
    store = SequenceStore.from_frame(pd.DataFrame(training, columns=columns))
    evaluation = EvaluationSet.from_holdout(store, pd.DataFrame(holdout, columns=columns))
    config = json.loads((repo / "configs/table1.json").read_text())["datasets"][PROFILE]
    with TemporaryDirectory() as cache, redirect_stdout(sys.stderr):
        model = build_pctm(store, Path(cache), config["pctm"])
        _, rows = recommend_pctm(model, evaluation, config["max_history"])
    if rows[Columns.User].tolist() != [user for user in users for _ in range(LIMIT)]:
        raise ValueError("Unexpected Spotify reference list lengths or users")
    scored = list(zip(rows[Columns.Item].map(str), rows[Columns.Score], strict=True))
    return COMMIT, [scored[i : i + LIMIT] for i in range(0, len(scored), LIMIT)]


def reference_matches(native, reference):
    pairs = list(zip(native, reference, strict=True))
    return {
        "matchingLists": sum(
            [item for item, _ in expected] == [item for item, _ in actual]
            for expected, actual in pairs
        ),
        "matchingItemsAndFloat32Scores": sum(
            score_bytes([left]) == score_bytes([right])
            for expected, actual in pairs
            for left, right in zip(expected, actual, strict=True)
        ),
    }


def evaluate(archive, spotify=None, *, spotify_only=False):
    events = load_events(archive)
    # Use the timestamp at zero-based rank 80,000. Equal timestamps stay together.
    cutoff = events[80_000][0]
    histories, first, counts = split(events, cutoff)
    training = [history for _, history in sorted(histories.items())]
    users = [user for user in sorted(first) if user in histories and first[user] in counts]
    queries = [histories[user] for user in users]
    targets = [first[user] for user in users]
    catalog = set(counts)
    if spotify_only:
        commit, reference = spotify_rows(spotify, events, cutoff, users, first)
        validate(reference, queries, catalog)
        return {
            "commit": commit,
            "platform": f"{platform.system()} {platform.machine()}",
            "python": platform.python_version(),
            "lists": len(reference),
            "float32Scores": len(reference) * LIMIT,
            "rankingsSha256": ranking_digest(reference),
        }

    from open_recommender import Recommender

    requests = [{"history": history, "limit": LIMIT, "withScores": True} for history in queries]
    data = (
        "\n".join(map(json.dumps, [{"histories": training, "profile": PROFILE}, *requests])) + "\n"
    )
    native = run([str(Path("target/release/recommender-engine").resolve()), "pctm"], data)
    node = run([which("node") or "/usr/bin/node", "benchmarks/movielens.ts"], data)
    model = Recommender.fit(training)
    python = [model.recommend_with_scores(history, limit=LIMIT) for history in queries]
    for rows in (native, node, python):
        validate(rows, queries, catalog)
    parity(native, "Node Wasm", node)
    parity(native, "Python Embedded", python)
    report = {
        "archiveSha256": SHA256,
        "profile": PROFILE,
        "cutoffUtc": datetime.fromtimestamp(cutoff, timezone.utc).isoformat(),
        "ratings": len(events),
        "trainingRatings": counts.total(),
        "trainingUsers": len(training),
        "trainingMovies": len(catalog),
        "holdoutUsers": len(first),
        "coldUsers": sum(user not in histories for user in first),
        "returningUsersWithUnknownTarget": sum(
            user in histories and target not in counts for user, target in first.items()
        ),
        "matchingLists": len(queries),
        "matchingFloat32Scores": len(queries) * LIMIT,
        "rankingsSha256": ranking_digest(native),
        "popularity": metrics(popularity(counts, queries), targets),
        "nextItem": metrics(next_item(training, counts, queries), targets),
        "pctm": metrics([[item for item, _ in row] for row in native], targets),
    }
    if spotify is not None:
        commit, reference = spotify_rows(spotify, events, cutoff, users, first)
        validate(reference, queries, catalog)
        report["spotifyReference"] = {
            "commit": commit,
            "platform": f"{platform.system()} {platform.machine()}",
            "python": platform.python_version(),
            **reference_matches(native, reference),
        }
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    reference = parser.add_mutually_exclusive_group()
    reference.add_argument("--spotify", type=Path, help="compare to the pinned Spotify checkout")
    reference.add_argument("--spotify-only", type=Path, help="export the pinned reference digest")
    args = parser.parse_args()
    result = evaluate(
        args.archive, args.spotify or args.spotify_only, spotify_only=args.spotify_only is not None
    )
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
