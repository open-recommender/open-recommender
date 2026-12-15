"""Audit ordinary rustfmt declarations and protect reviewed evidence on PRs."""

import hashlib
import json
import os
import re
import subprocess
from pathlib import Path

REPORT = Path("proofs/README.md")
LOCK = Path("proofs/scope.json")
LEVELS = ("unchecked", "tested", "bounded", "proved")


def inventory():
    records = {}
    for line in REPORT.read_text().splitlines():
        if ".rs " not in line or not line.startswith("|"):
            continue
        source, names, level, evidence = map(str.strip, line.strip("|").split("|"))
        if level not in LEVELS or not evidence:
            raise SystemExit(f"Missing evidence or unknown level in {line}")
        for name in names.split(", "):
            key = f"{source}::{name}"
            if key in records:
                raise SystemExit(f"Duplicate review for {key}")
            records[key] = level
    return records


def declarations():
    pattern = re.compile(
        r"^( *)(?:pub(?:\([^)]*\))? +)?(?:(?:const|async|unsafe|extern(?: \"[^\"]+\")?) +)*fn +(\w+)"
    )
    for root in ("engine/src", "python/src"):
        for path in sorted(Path(root).rglob("*.rs")):
            lines = path.read_text().splitlines()
            test = False
            for i, line in enumerate(lines):
                if line.strip() == "#[test]":
                    test = True
                match = pattern.match(line)
                if not match:
                    continue
                if not test:
                    indent, name = match.groups()
                    end = i if line.endswith(";") else lines.index(indent + "}", i + 1)
                    body = "\n".join(lines[i : end + 1])
                    yield f"{path}::{name}", hashlib.sha256(body.encode()).hexdigest()
                test = False


def main():
    levels = inventory()
    functions = list(declarations())
    if len(dict(functions)) != len(functions) or levels.keys() != dict(functions).keys():
        raise SystemExit(
            f"Review missing or duplicate declarations: {levels.keys() ^ dict(functions).keys()}"
        )
    current = {key: [levels[key], digest] for key, digest in functions}
    if "unchecked" in levels.values():
        raise SystemExit("Unverified Rust functions require review")
    roots = set()
    workflow = Path(".github/workflows/formal.yml").read_text()
    for request in Path("engine").glob("*-request.json"):
        data = json.loads(request.read_text())
        for root in data["scope"]["roots"]:
            roots.add(f"engine/src/{data['compilation']['crate_root']}::{root}")
        if f"cargo anneal verify --request {request} " not in workflow:
            raise SystemExit(f"Missing Anneal job for {request}")
    if roots != {key for key in levels if levels[key] == "proved"}:
        raise SystemExit("Anneal scope differs from reviewed functions")
    harnesses = []
    for path in Path("proofs").glob("*.rs"):
        for name in re.findall(
            r"^#\[kani::proof\]\n(?:#\[.*\]\n)*fn (\w+)\(\)", path.read_text(), re.M
        ):
            harnesses.append(f"{path}::{name}")
            if not re.search(rf"\b{re.escape(name)}\b", workflow):
                raise SystemExit(f"Missing Kani job for {name}")
    for level in LEVELS:
        print(level, list(levels.values()).count(level))
    report = {"functions": current, "harnesses": sorted(harnesses)}
    if os.getenv("REVIEW_SCOPE") == "1" and not os.getenv("CI"):
        LOCK.write_text(json.dumps(report, sort_keys=True, indent=2) + "\n")
    if json.loads(LOCK.read_text()) != report:
        raise SystemExit(
            "Review changed functions, then run REVIEW_SCOPE=1 bash scripts/check-proof-scope.sh"
        )
    base = os.getenv("SCOPE_BASE")
    if base and subprocess.check_output(["git", "ls-tree", base, "--", str(LOCK)]):
        previous = json.loads(subprocess.check_output(["git", "show", f"{base}:{LOCK}"]))
        if missing := set(previous["harnesses"]) - set(harnesses):
            raise SystemExit(f"Removed Kani harnesses: {missing}")
        for key, (level, _) in previous["functions"].items():
            if key in levels and LEVELS.index(levels[key]) < LEVELS.index(level):
                raise SystemExit(f"Evidence regression for {key}: {level} -> {levels[key]}")


if __name__ == "__main__":
    main()
