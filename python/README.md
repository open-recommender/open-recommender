# OpenRecommender for Python

Install from the repository root with `python -m pip install ./python` using CPython 3.10–3.14 and Rust 1.100.1. A matching prebuilt wheel needs no Rust toolchain.

Upgrade the HTTP server to v0.6.0 before using this client. It sends `occurredAt` even when called with the legacy option.

```python
from open_recommender import Recommender

model = Recommender.fit([["A", "B"], ["A", "C"]])
saved = model.serialize()
restored = Recommender.deserialize(saved)
print(restored.recommend(["A"], limit=2))  # ['C', 'B']
```

Use oldest-first histories. Keep your own interaction records. Only restore trusted snapshots up to 64 MiB. The model format is shared with Rust and Node. For server-backed recommendations, see the [Python guide](https://open-recommender.github.io/open-recommender/python/).

The HTTP client's `track` method accepts `occurred_at` and defaults it to the current UTC time. `watched_at` is a deprecated alias. Pass at most one timestamp option.
