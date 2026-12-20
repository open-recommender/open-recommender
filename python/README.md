# OpenRecommender for Python

Install from the repository root with `python -m pip install ./python` using CPython 3.10–3.14 and Rust 1.100.1. A matching prebuilt wheel needs no Rust toolchain.

For HTTP use, pair this client with the v1 server. The embedded engine runs independently.

```python
from open_recommender import Recommender

model = Recommender.fit([["A", "B"], ["A", "C"]])
saved = model.serialize()
restored = Recommender.deserialize(saved)
print(restored.recommend(["A"], limit=2))  # ['C', 'B']
```

Use oldest-first histories. Keep your own interaction records. Only restore trusted snapshots. Use `model.save(path)` with a new file and `Recommender.load(path)` for files up to 512 MiB. The byte API accepts snapshots up to 512 MiB. Prefer streaming file I/O for large models. The model format is shared with Rust and Node. For server-backed recommendations, see the [Python guide](https://open-recommender.github.io/open-recommender/python/).

The HTTP client's `track` method accepts `occurred_at` and defaults it to the current UTC time.
