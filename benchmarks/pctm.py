# /// script
# requires-python = ">=3.10,<3.11"
# dependencies = ["numpy==1.26.4","pandas==2.3.3","scipy==1.12.0","rectools==0.13.0"]
# ///
"""Compare PCTM ranks and scores against Spotify Research on KuaiRand and the original paper splits."""

import argparse
import hashlib
import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory

import numpy as np
import pandas as pd
from equations import LIMIT, check_equations, synthetic_histories
from evaluate import CUTOFF, GOLDEN, SHA256, digest, prepare, rank, read, sample
from rectools import Columns

COMMIT = "705710f78abd613cd8ee139f7435d813eef2f8ab"
HERE = Path(__file__).resolve().parent


def frame(rows):
    return pd.DataFrame(
        {
            Columns.User: rows.user_id.to_numpy(),
            Columns.Item: rows.video_id.to_numpy(),
            Columns.Datetime: pd.to_datetime(rows.time_ms.to_numpy(), unit="ms"),
            Columns.Weight: 1.0,
            "_source_order": np.arange(len(rows)),
        }
    )


def check_source(repo):
    def git(*args):
        return subprocess.check_output(  # noqa: S603 - fixed git subcommands
            [which("git") or "/usr/bin/git", "-C", str(repo), *args], text=True
        ).strip()

    if git("rev-parse", "HEAD") != COMMIT or git("status", "--porcelain"):
        raise ValueError(f"Use a clean upstream checkout at {COMMIT}")
    sys.path.insert(0, str(repo / "src"))


def compare(profile, histories, queries):
    data = json.dumps({"histories": histories, "profile": profile}) + "\n" + queries
    native = subprocess.check_output(  # noqa: S603 - data only via stdin
        [str(Path("target/release/recommender-engine").resolve()), "pctm"], text=True, input=data
    )
    wasm = subprocess.check_output(  # noqa: S603 - fixed local script
        [which("node") or "/usr/bin/node", "benchmarks/pctm.ts"], text=True, input=data
    )
    if native != wasm:
        raise RuntimeError(f"Native and Wasm results differ for {profile}")
    return [json.loads(line) for line in native.splitlines()]


def check_scores(name, observed, expected):
    scores = np.array([score for row in observed for _, score in row], dtype=np.float32)
    if scores.shape != expected.shape or not np.isfinite([scores, expected]).all():
        raise ValueError(f"Missing or invalid scores for {name}")
    # A single rounding step can reverse a near tie. Compare every float32 bit.
    reference = np.asarray(expected, dtype=np.float32)
    np.testing.assert_array_equal(scores.view(np.uint32), reference.view(np.uint32), err_msg=name)
    print(f"{name} scores={scores.size} exact={scores.size}", flush=True)


def check_top_ten(name, users, rows, observed):
    n = len(users)
    if not np.array_equal(rows[Columns.User].to_numpy(), np.repeat(users, 10)):
        raise ValueError("Unexpected recommendation order")
    expected = rows[Columns.Item].to_numpy().reshape(n, 10)
    if len(observed) != n:
        raise ValueError("Incomplete recommendation lists")
    matches = sum(
        [item for item, _ in actual_ids] == list(map(str, expected_ids))
        for actual_ids, expected_ids in zip(observed, expected, strict=True)
    )
    if matches != n:
        raise ValueError(f"{name} differs on {n - matches} of {n} rankings")
    check_scores(name, observed, rows[Columns.Score].to_numpy())
    return expected


def rankings(train, first, configs):
    train, first = frame(train), frame(first)
    by_user = train.groupby(Columns.User)[Columns.Item].agg(list).to_dict()
    catalog = set(train[Columns.Item])
    valid = [
        u in by_user and v in catalog and v not in by_user[u]
        for u, v in zip(first[Columns.User], first[Columns.Item], strict=True)
    ]
    return check_rankings(train, first.loc[valid].reset_index(drop=True), configs)


def check_rankings(train, test, configs):
    from capacity_probes.metrics import official_metrics
    from capacity_probes.models.pctm import build_pctm, recommend_pctm
    from capacity_probes.sequences import EvaluationSet, SequenceStore

    store = SequenceStore.from_frame(train)
    evaluation = EvaluationSet.from_holdout(store, test)
    n = len(evaluation.users)
    if not np.array_equal(evaluation.users, np.sort(test[Columns.User])):
        raise ValueError("Changed evaluation users or order")
    ids = list(map(str, store.catalog))
    histories = [[ids[i] for i in store.group_items(g)] for g in range(len(store.group_users))]
    queries = "".join(
        json.dumps({"history": histories[g], "limit": 10, "withScores": True}) + "\n"
        for g in evaluation.groups
    )
    models = {}
    with TemporaryDirectory() as cache, ThreadPoolExecutor(max_workers=1) as pool:
        for name, config in configs.items():
            actual = pool.submit(compare, name, histories, queries)
            model = build_pctm(store, Path(cache), config["pctm"])
            stats, rows = recommend_pctm(model, evaluation, config["max_history"])
            expected = check_top_ten(name, evaluation.users, rows, actual.result())
            metrics = official_metrics(rows, train, test)
            if not np.isclose(stats.ndcg10, metrics["ndcg@10"]) or not np.isclose(
                stats.recall10, metrics["recall@10"]
            ):
                raise ValueError("Evaluator disagreement")
            models[name] = {
                "matching": n,
                "hits": round(n * metrics["recall@10"]),
                "hit": metrics["recall@10"],
                "ndcg": metrics["ndcg@10"],
                "unique": len(np.unique(expected)),
                "listsSha256": hashlib.sha256(expected.astype("<i8").tobytes()).hexdigest(),
            }
            print(name, models[name], flush=True)
    return n, models


def check_limits(configs):
    """Compare every API limit to prefixes of the authors' untruncated rankings."""
    from capacity_probes.models.pctm import _recommend_pctm_rows, build_pctm, kernel_weights
    from capacity_probes.sequences import EvaluationSet, SequenceStore

    training, viewers = synthetic_histories()
    columns = ["user_id", "time_ms", "video_id"]
    events = [(u, t, item) for u, h in enumerate(training) for t, item in enumerate(h)]
    targets = [(u, len(h), LIMIT) for u, h in enumerate(viewers)]
    store = SequenceStore.from_frame(frame(pd.DataFrame(events, columns=columns)))
    evaluation = EvaluationSet.from_holdout(store, frame(pd.DataFrame(targets, columns=columns)))
    histories = [list(map(str, h)) for h in training]
    queries = "".join(
        json.dumps({"history": h, "limit": k, "withScores": True}) + "\n"
        for h in histories[: len(viewers)]
        for k in range(1, LIMIT + 1)
    )
    with TemporaryDirectory() as cache:
        for name, config in configs.items():
            model = build_pctm(store, Path(cache), config["pctm"])
            weighted = evaluation.history_matrix(
                config["max_history"],
                lambda length, spec=config["pctm"]["kernel"]: kernel_weights(spec, length),
            )
            _, rows = _recommend_pctm_rows(model, evaluation, weighted, k=LIMIT)
            observed = compare(name, histories, queries)
            full = observed[LIMIT - 1 :: LIMIT]
            expected = rows.groupby(Columns.User)[Columns.Item].agg(list)
            if len(observed) != len(viewers) * LIMIT or list(expected.index) != list(
                range(len(viewers))
            ):
                raise ValueError(f"Incomplete comparison for {name}")
            for user, ranking in enumerate(full):
                if [item for item, _ in ranking] != list(map(str, expected[user])):
                    raise ValueError(f"{name} rank mismatch at length {user + 1}")
                for k in range(1, LIMIT + 1):
                    if observed[user * LIMIT + k - 1] != ranking[:k]:
                        raise ValueError(f"{name} changed prefix at length {user + 1}, limit {k}")
            check_scores(name, full, rows[Columns.Score].to_numpy())
            check_equations(training, viewers, config, full)
            print(f"{name} matched {len(observed)} requests including all limits", flush=True)


def synthetic(settings):
    """Exercise all kernel lengths, repeats, unseen edges and both history cutoffs."""
    fixture = json.loads((HERE / "pctm-fixture.json").read_text())
    configs = {name: settings[name] for name in ("ml1m", "ml20m", "beauty", "sports", "toys")}
    columns = ["user_id", "time_ms", "video_id"]
    events = [
        (user, position, int(item))
        for user, history in enumerate(fixture["histories"])
        for position, item in enumerate(history)
    ]
    rankings(
        pd.DataFrame(events, columns=columns),
        pd.DataFrame([(0, len(events), 5)], columns=columns),
        configs,
    )

    # The oldest seen item falls outside the scoring window for long histories.
    # More than 100 distinct successors make row pruning observable.
    lengths = range(1, 202)
    watches = [(n, t, 500 if t == 0 else 1 + t % 3) for n in lengths for t in range(n)]
    for item in range(10, 161):
        watches.extend([(item + 1000, 0, 3), (item + 1000, 1, item)])
    for user in range(2000, 2020):
        watches.extend([(user, 0, 3), (user, 1, 500)])
    train = pd.DataFrame(watches, columns=columns)
    test = pd.DataFrame([(n, n, 10) for n in lengths], columns=columns)
    rankings(train, test, configs)
    check_limits(configs)


def small_samples(train, first, config):
    for size, cap in [(5000, 500), (50000, 3000)]:
        for seed in (42, 73, 123):
            rows = sample(train, cap, size, seed)
            catalog = sorted(map(int, rows.video_id.unique()), key=digest)
            index = {v: i for i, v in enumerate(catalog)}
            _, popular, _, pairs, _ = prepare(rows, first, index, CUTOFF)
            n, models = rankings(rows, first, {"ml1m": config})
            if n != len(pairs):
                raise ValueError("Popularity and PCTM used different evaluation groups")
            yield {
                "events": len(rows),
                "seed": seed,
                "evaluated": n,
                "popularHits": sum(v in rank(h, popular, None, 20) for h, v in pairs),
                "pctmHits": models["ml1m"]["hits"],
                "listsSha256": models["ml1m"]["listsSha256"],
            }


def paper(repo, data, names):
    check_source(repo)
    from capacity_probes.data import verify_processed
    from capacity_probes.io import read_interactions

    settings = json.loads((repo / "configs/table1.json").read_text())
    evidence = repo / "artifacts/table1-clean-room/model-metadata"
    baseline = json.loads((HERE / "pctm-paper.json").read_text())
    if baseline["commit"] != COMMIT or set(baseline["models"]) != {"beauty", "sports", "toys"}:
        raise ValueError("Unexpected paper comparison revision or dataset coverage")
    for name in names:
        config = settings["datasets"][name]
        directory = config["directory"]
        verify_processed(repo, data, [directory])
        split = data / directory / "leave_one_out"
        train = read_interactions(split / "train.csv")
        test = read_interactions(split / "holdout.csv")
        n, models = check_rankings(train, test, {name: config})
        expected = json.loads((evidence / name / "pctm.json").read_text())
        if n != expected["custom_metrics"]["users"] or expected["config"] != config["pctm"]:
            raise ValueError(f"Unexpected population or configuration for {name}")
        result = models[name]
        reported = settings["reported_ndcg10"][name]["pctm"]
        if round(result["ndcg"], 4) != reported:
            raise ValueError(f"Table 1 NDCG mismatch for {name}")
        for metric, key in (("ndcg", "ndcg@10"), ("hit", "recall@10")):
            value = expected["official_metrics"][key]
            if not np.isclose(result[metric], value, rtol=0, atol=1e-12):
                raise ValueError(f"Metadata mismatch for {name} {key}")
        if name in baseline["models"]:
            verify_model(name, result, baseline["models"][name])


def run(repo, archive):
    check_source(repo)
    configs = json.loads((repo / "configs/table1.json").read_text())["datasets"]
    train, first = read(archive)
    profiles = ("ml1m", "ml20m", "beauty", "sports", "toys")
    n, models = rankings(train, first, {name: configs[name] for name in profiles})
    if n != GOLDEN["evaluated"]:
        raise ValueError("Changed evaluation size")
    return {
        "commit": COMMIT,
        "inputSha256": SHA256,
        "evaluated": n,
        "models": models,
        "samples": list(small_samples(train, first, configs["ml1m"])),
    }


def verify_model(name, actual, expected):
    if actual.keys() != expected.keys():
        raise ValueError(f"Unexpected result fields for {name}")
    for key, value in actual.items():
        if key in ("hit", "ndcg"):
            if np.isclose(value, expected[key], rtol=0, atol=1e-12):
                continue
        elif value == expected[key]:
            continue
        raise ValueError(f"Reference {key} changed for {name}")


def check_kuairand(repo, archive):
    report = run(repo, archive)
    baseline = json.loads((HERE / "pctm.json").read_text())
    actual, expected = report.pop("models"), baseline.pop("models")
    if report != baseline or actual.keys() != expected.keys():
        raise ValueError("KuaiRand reference results changed")
    for name, model in actual.items():
        verify_model(name, model, expected[name])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path, help="Pinned Spotify Research checkout")
    parser.add_argument("input", type=Path, nargs="?", help="KuaiRand archive or paper data root")
    parser.add_argument(
        "--table1", nargs="+", choices=["beauty", "sports", "toys", "ml1m", "ml20m"]
    )
    args = parser.parse_args()
    if args.table1 and not args.input:
        parser.error("--table1 requires processed paper data")
    if not args.input:
        check_source(args.repo.resolve())
        synthetic(json.loads((args.repo / "configs/table1.json").read_text())["datasets"])
    elif args.table1:
        paper(args.repo.resolve(), args.input, args.table1)
    else:
        check_kuairand(args.repo.resolve(), args.input)
