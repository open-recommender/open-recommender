from pathlib import Path
from struct import pack
from time import perf_counter_ns

from open_recommender import Recommender

model = Recommender.load("model.pctm")
excluded = ["1", "2"]
for line in Path("queries").read_text().splitlines():
    history = line.split()
    start = perf_counter_ns()
    items = model.recommend_with_scores(history, limit=10, excluded=excluded)
    ns = perf_counter_ns() - start
    print(ns, *(f"{key} {int.from_bytes(pack('>f', score), 'big')}" for key, score in items))
