# /// script
# requires-python = ">=3.10,<3.11"
# dependencies = ["numpy==1.26.4","pandas==2.3.3","scipy==1.12.0"]
# ///
"""Offline experiment only. No per-user data is written to disk."""

import hashlib
import json
import subprocess
import sys
import tarfile
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.sparse import csr_matrix

CUTOFF = int(pd.Timestamp("2022-04-22 00:00:00+08:00").timestamp() * 1000)
DAY = 86400000
SHA256 = "c814bf6f3624c0cfae83c57de3df26b2ed206e5c57bab4c4dcbfabbabe20cbf0"
FILES = ["log_standard_4_08_to_4_21_pure.csv", "log_standard_4_22_to_5_08_pure.csv"]
GOLDEN = json.loads(Path(__file__).with_name("expected.json").read_text())


def read_watches(path):
    if hashlib.sha256(path.read_bytes()).hexdigest() != SHA256:
        raise ValueError("Expected the KuaiRand-Pure archive described in README.md")
    with tarfile.open(path) as archive:
        raw = pd.concat(
            [
                pd.read_csv(
                    archive.extractfile("KuaiRand-Pure/data/" + name),
                    usecols=[
                        "user_id",
                        "video_id",
                        "time_ms",
                        "long_view",
                        "duration_ms",
                        "is_rand",
                    ],
                )
                for name in FILES
            ],
            ignore_index=True,
        )
    keep = raw.query("long_view == 1 and duration_ms > 0 and is_rand == 0")
    unique = keep.drop_duplicates(["user_id", "time_ms", "video_id"])
    single = unique.drop_duplicates(["user_id", "time_ms"], keep=False).sort_values(
        ["user_id", "time_ms"]
    )
    if [len(raw), len(keep), len(unique), len(single)] != [
        GOLDEN[k] for k in ["rows", "positive", "unique", "unambiguous"]
    ]:
        raise ValueError("Watch selection counts changed")
    return single


def read(path):
    single = read_watches(path)
    train = single[(single.time_ms >= CUTOFF - 14 * DAY) & (single.time_ms < CUTOFF)]
    test = single[(single.time_ms >= CUTOFF) & (single.time_ms < CUTOFF + 14 * DAY)]
    if train.time_ms.max() >= test.time_ms.min():
        raise ValueError("Training and test windows overlap")
    if len(train) != GOLDEN["train"] or len(test) != GOLDEN["test"]:
        raise ValueError("Unexpected chronological split")
    return train, test.drop_duplicates("user_id")


def digest(value):
    return hashlib.sha256(str(value).encode()).digest()


def sample(train, items, budget, seed):
    def order(value):
        return digest(f"{seed}/{value}")

    catalog = sorted(train.video_id.unique(), key=order)[:items]
    inside = train[train.video_id.isin(catalog)]
    counts = inside.groupby("user_id").size()
    users = []
    for user in sorted(counts.index, key=order):
        if counts[user] <= budget:
            users.append(user)
            budget -= counts[user]
    return inside[inside.user_id.isin(users)]


def weights(n):
    head = 0.6 ** np.arange(min(n, 7))
    normalized = head / head.sum()
    if n <= 7:
        return normalized.tolist()
    return np.r_[normalized * 0.8, np.full(n - 7, 0.2 / (n - 7))].tolist()


KERNELS = {k: weights(k) for k in range(1, 21)}


def transitions(train, ix, full):
    users = train.user_id.to_numpy()
    items = train.video_id.map(ix).to_numpy()
    n = len(ix)
    matrix = csr_matrix((n, n), dtype=np.float64)
    for offset in range(1, 21):
        valid = users[:-offset] == users[offset:]
        pairs = items[:-offset][valid], items[offset:][valid]
        matrix += csr_matrix((np.ones(valid.sum()) / offset, pairs), shape=matrix.shape)
        if offset == 1:
            adjacent = matrix.copy()

    def rows(mat, truncate=True):
        result = []
        for i in range(n):
            segment = slice(mat.indptr[i], mat.indptr[i + 1])
            ids, vals = mat.indices[segment], mat.data[segment]
            order = np.lexsort((ids, -vals))
            if truncate:
                order = order[:100]
            scores = vals if mat is adjacent else np.log1p(vals * n / 150)
            result.append([(int(ids[k]), float(scores[k])) for k in order])
        return result

    return rows(adjacent), rows(matrix), rows(matrix, False) if not full else None


def demo_filter(model, histories, train, catalog, pop, categories):
    support = defaultdict(Counter)
    for h in histories.values():
        for a, b in {(a, b) for i, a in enumerate(h) for b in h[i + 1 : i + 21]}:
            support[a][b] += 1
    filtered = [[(b, w) for b, w in row if support[a][b] >= 5] for a, row in enumerate(model)]
    if categories:
        from labels import read_labels

        labels = read_labels(categories)
        counts = Counter(i for h in histories.values() for i in h)
        durations = train.groupby("video_id").duration_ms.median()
        order = [i for i in pop if counts[i] >= 5]
        meta = {
            i: [
                catalog[i],
                labels[catalog[i]],
                max(1, round(durations[catalog[i]] / 1000)),
                counts[i],
            ]
            for i in order
        }
        rows = {
            i: [[b, w, support[i][b]] for b, w in filtered[i] if b != i]
            for i in order
            if filtered[i]
        }
        target = Path("benchmarks/dist/demo.json")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(
            json.dumps(
                {"meta": meta, "order": order, "rows": rows, "kernels": KERNELS},
                ensure_ascii=False,
                separators=(",", ":"),
            )
        )
    return filtered


def rank_with_counts(h, order, model, window):
    seen = set(h)
    scores = defaultdict(float)
    if model is not None and h:
        recent = h[-window:]
        kernel = KERNELS.get(len(recent)) or weights(len(recent))
        for a, weight in zip(reversed(recent), kernel, strict=True):
            for b, w in model[a]:
                if b not in seen:
                    scores[b] += w * weight
    out = sorted(scores, key=lambda i: (-scores[i], i))[:10]
    for i in order:
        if len(out) >= 10:
            break
        if i not in seen and i not in scores:
            out.append(i)
    if len(out) != 10 or len(set(out)) != 10 or not seen.isdisjoint(out):
        raise RuntimeError("Expected ten distinct unseen items")
    return out, min(len(scores), len(out))


def rank(h, order, model, window):
    return rank_with_counts(h, order, model, window)[0]


def compare(histories, order, catalog, samples, expected, minimum, width):
    def ids(row):
        return [str(catalog[i]) for i in row]

    data = {
        "histories": [ids(row) for row in histories.values()],
        "popular": ids(order),
        "minSupport": minimum,
        "width": width,
    }
    lines = [json.dumps(data)] + [
        json.dumps((ids(h), ids(out))) for (h, _), out in zip(samples, expected, strict=True)
    ]
    return compare_engines(lines)


def compare_engines(lines, *, replay=False):
    command = ["node", "benchmarks/compare.ts"]
    if replay:
        command.append("--replay")
    result = subprocess.run(  # noqa: S603 - fixed local comparison script, data only via stdin
        command,
        input="\n".join(lines),
        stdout=subprocess.PIPE,
        text=True,
        check=True,
    )
    return json.loads(result.stdout)


def prepare(train, test, ix, cutoff):
    histories = {int(u): [ix[v] for v in h] for u, h in train.groupby("user_id").video_id}
    recent = Counter(ix[v] for v in train[train.time_ms >= cutoff - 7 * DAY].video_id)
    day = Counter(ix[v] for v in train[train.time_ms >= cutoff - DAY].video_id)
    pop = sorted(range(len(ix)), key=lambda i: -recent[i])
    daily = sorted(pop, key=lambda i: -day[i])
    samples = []
    excluded = Counter()
    for user, video in test[["user_id", "video_id"]].itertuples(index=False, name=None):
        if user not in histories:
            excluded["coldUser"] += 1
        elif video not in ix:
            excluded["unknownVideo"] += 1
        elif ix[video] in histories[user]:
            excluded["repeat"] += 1
        else:
            samples.append((histories[user], ix[video]))
    return histories, pop, daily, samples, excluded


def evaluate(train, test, label, categories=None):
    full = label == "original"
    catalog = sorted(map(int, train.video_id.unique()), key=digest)
    ix = {v: i for i, v in enumerate(catalog)}
    histories, pop, daily, samples, excluded = prepare(train, test, ix, CUTOFF)
    if full and (len(samples) != GOLDEN["evaluated"] or excluded != GOLDEN["excluded"]):
        raise RuntimeError("Eligible viewers changed")
    last, pctm, unbounded = transitions(train, ix, full)
    models = {"pop": None, "daily": None, "last": last, "pctm": pctm}
    if full:
        models["demo"] = demo_filter(pctm, histories, train, catalog, pop, categories)
    else:
        models["unbounded"] = unbounded
    result = {
        "label": label,
        "events": len(train),
        "users": len(histories),
        "items": len(ix),
        "excluded": excluded,
        "evaluated": len(samples),
    }
    print(json.dumps(result), flush=True)
    scores = {}
    for name, model in models.items():
        order = daily if name == "daily" else pop
        predictions = [rank(h, order, model, 1 if name == "last" else 20) for h, _ in samples]
        dcg = np.array(
            [
                1 / np.log2(out.index(t) + 2) if t in out else 0.0
                for (_, t), out in zip(samples, predictions, strict=True)
            ]
        )
        scores[name] = dcg
        metrics = {
            "hits": int((dcg > 0).sum()),
            "hit": float((dcg > 0).mean()),
            "ndcg": float(dcg.mean()),
            "unique": len(set().union(*predictions)),
        }
        if full:
            ref = GOLDEN["models"][name]
            if not (
                metrics["hits"] == ref["hits"]
                and metrics["unique"] == ref["unique"]
                and abs(metrics["ndcg"] - ref["ndcg"]) < 1e-8
            ):
                raise RuntimeError(f"Frozen {name} metrics changed")
        if name in ("pctm", "demo", "unbounded"):
            metrics.update(
                compare(
                    histories,
                    order,
                    catalog,
                    samples,
                    predictions,
                    5 if name == "demo" else 1,
                    0 if name == "unbounded" else 100,
                )
            )
        result[name] = metrics
        print(name, metrics, flush=True)
    baseline = max(["pop", "daily", "last"], key=lambda name: scores[name].mean())
    diff = scores["pctm"] - scores[baseline]
    rng = np.random.default_rng(422)
    result["bestObservedBaseline"] = baseline
    result["ndcgDeltaInterval"] = np.quantile(
        [rng.choice(diff, len(diff)).mean() for _ in range(2000)], [0.025, 0.975]
    ).tolist()
    return result


def main():
    train, test = read(Path(sys.argv[1]))
    categories = Path(sys.argv[2]) if len(sys.argv) > 2 else None
    output = [evaluate(train, test, "original", categories)]
    for items, budget in [(500, 5000), (3000, 50000)]:
        output.extend(
            evaluate(sample(train, items, budget, seed), test, f"{budget}-{seed}")
            for seed in [42, 73, 123]
        )
    target = Path("benchmarks/dist/results.json")
    target.parent.mkdir(exist_ok=True)
    target.write_text(json.dumps(output, indent=2) + "\n")
    if any(
        metrics.get("mismatches", 0)
        for item in output
        for metrics in item.values()
        if isinstance(metrics, dict)
    ):
        raise RuntimeError("Ranking mismatches. Inspect the aggregate report.")


if __name__ == "__main__":
    main()
