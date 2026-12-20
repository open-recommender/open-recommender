import json
import sys
from pathlib import Path
from struct import pack

cases = json.loads(Path("cases.json").read_text())
assert len(cases) == 300
assert all(c["limit"] == 10 and c["excluded"] == ["1", "2"] for c in cases)
if sys.argv[1] == "prepare":
    Path("queries").write_text("".join(" ".join(c["history"]) + "\n" for c in cases) * 6)
    sys.exit()

results = {}
for name in ["Rust", "Python", "Node", "Go", "Java", *sys.argv[2:]]:
    lines = Path(name + ".txt").read_text().splitlines()
    times = []
    for line, case in zip(lines, cases * 6, strict=True):
        ns, *values = map(int, line.split())
        assert len(values) == 20
        for i, item in enumerate(case["expected"]):
            assert values[2 * i] == int(item["id"])
            assert values[2 * i + 1] == int.from_bytes(pack(">f", item["score"]), "big")
        times.append(ns)
    rows = []
    for i in range(300, 1800, 300):
        batch = sorted(times[i : i + 300])
        rows.append([batch[149], batch[284], batch[296], sum(batch)])
    results[name] = rows
print(json.dumps(results))
