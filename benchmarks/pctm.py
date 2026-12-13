# /// script
# requires-python = ">=3.10,<3.11"
# dependencies = ["numpy==1.26.4","pandas==2.3.3","scipy==1.12.0","rectools==0.13.0"]
# ///
"""Compare ordered lists directly against Spotify Research on the KuaiRand split."""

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
        raise RuntimeError(f"Native and Wasm rankings differ for {profile}")
    return np.array([json.loads(line) for line in native.splitlines()], dtype=np.int64)


def rankings(train, first, configs):
    from capacity_probes.metrics import official_metrics
    from capacity_probes.models.pctm import build_pctm, recommend_pctm
    from capacity_probes.sequences import EvaluationSet, SequenceStore

    train, first = frame(train), frame(first)
    store = SequenceStore.from_frame(train)
    by_user = train.groupby(Columns.User)[Columns.Item].agg(list).to_dict()
    catalog = set(store.catalog)
    valid = [
        u in by_user and v in catalog and v not in by_user[u]
        for u, v in zip(first[Columns.User], first[Columns.Item], strict=True)
    ]
    test = first.loc[valid].reset_index(drop=True)
    evaluation = EvaluationSet.from_holdout(store, test)
    n = len(evaluation.users)
    if not np.array_equal(evaluation.users, test[Columns.User]):
        raise ValueError("Changed evaluation users or order")
    histories = [list(map(str, by_user[u])) for u in store.group_users]
    queries = "".join(
        json.dumps({"history": histories[g], "limit": 10}) + "\n" for g in evaluation.groups
    )
    models = {}
    with TemporaryDirectory() as cache, ThreadPoolExecutor(max_workers=1) as pool:
        for name, config in configs.items():
            actual = pool.submit(compare, name, histories, queries)
            model = build_pctm(store, Path(cache), config["pctm"])
            stats, rows = recommend_pctm(model, evaluation, config["max_history"])
            if not np.array_equal(rows[Columns.User].to_numpy(), np.repeat(evaluation.users, 10)):
                raise ValueError("Unexpected recommendation order")
            expected = rows[Columns.Item].to_numpy().reshape(n, 10)
            observed = actual.result()
            if observed.shape != expected.shape:
                raise ValueError("Incomplete recommendation lists")
            equal = np.all(observed == expected, axis=1)
            if not equal.all():
                raise ValueError(f"{name} differs on {n - equal.sum()} of {n} rankings")
            metrics = official_metrics(rows, train, test)
            if not np.isclose(stats.ndcg10, metrics["ndcg@10"]) or not np.isclose(
                stats.recall10, metrics["recall@10"]
            ):
                raise ValueError("Evaluator disagreement")
            models[name] = {
                "matching": int(equal.sum()),
                "hits": round(n * metrics["recall@10"]),
                "hit": metrics["recall@10"],
                "ndcg": metrics["ndcg@10"],
                "unique": len(np.unique(expected)),
                "listsSha256": hashlib.sha256(expected.astype("<i8").tobytes()).hexdigest(),
            }
            print(name, models[name], flush=True)
    return n, models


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


if __name__ == "__main__":
    report = run(Path(sys.argv[1]).resolve(), Path(sys.argv[2]))
    baseline = json.loads((HERE / "pctm.json").read_text())
    for name, model in report["models"].items():
        expected = baseline["models"][name]
        for metric in ("hit", "ndcg"):
            if not np.isclose(model.pop(metric), expected.pop(metric), rtol=0, atol=1e-12):
                raise SystemExit(f"Reference {metric} changed for {name}")
    if report != baseline:
        raise SystemExit("Reference results changed")
