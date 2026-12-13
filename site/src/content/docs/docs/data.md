---
title: Evaluate and import
description: Test next-watch predictions against popularity in a temporary database, then import recent watches.
---

Start with an offline comparison. It uses an in-memory SQLite database and leaves your running server untouched. Import only when you are ready to write to a project.

## Prepare a watch file

Use one [watch event](../api/#record-a-watch) per line, with no blank lines or surrounding array. Use pseudonymous IDs and keep the file outside version control. This small example is for checking the comparison command.

```sh
HISTORY_DIR=$(mktemp -d)
cat > "$HISTORY_DIR/history.jsonl" <<'JSON'
{"eventId":"p1","userId":"u9","itemId":"film-A","watchedAt":"2026-12-06T10:00:00Z"}
{"eventId":"p2","userId":"u9","itemId":"film-C","watchedAt":"2026-12-06T10:15:00Z"}
{"eventId":"p3","userId":"u7","itemId":"film-A","watchedAt":"2026-12-07T10:00:00Z"}
{"eventId":"p4","userId":"u7","itemId":"film-C","watchedAt":"2026-12-08T10:00:00Z"}
JSON
```

## Compare against popularity

Use Node.js 26.15 and pnpm 12.29. Follow the [development setup](https://github.com/open-recommender/open-recommender#develop-locally) through `pnpm build:engine`. Run this command from the repository root.

```sh
pnpm compare "$HISTORY_DIR/history.jsonl" 2026-12-08T00:00:00Z
```

The cutoff separates training from prediction. The first three watches train the model. The fourth is the first watch for `u7` at or after the cutoff. Both strategies should find `film-C`. Look for `evaluation.eligible: 1` and `hits: 1` in both `popular` and `pctm`.

### Read the report

Training uses the preceding 28 days. The comparison skips a viewer if they have no history or their first target is new to the catalog or a repeat. It never substitutes a later watch.

| Field                 | Interpretation                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| `evaluation.eligible` | Number of viewers whose next watch can be scored. With zero eligible viewers the rates are null. |
| `hitAt10`             | Fraction of eligible viewers whose next video appears in the first ten results.                  |
| `ndcgAt10`            | Average rank score. A first-place hit scores 1. A miss scores 0.                                 |
| `coverageAt10`        | Fraction of the training catalog shown at least once.                                            |
| `personalized`        | Number of lists whose first result came from the model.                                          |

Check `modelAvailable` before comparing. The `pctm` run includes popularity fallback. A small sample or a high fallback rate can hide differences. Repeat on your own history at several cutoffs and keep popularity if the gains are inconsistent. The [benchmark report](https://github.com/open-recommender/open-recommender/blob/main/benchmarks/README.md) includes a case where popularity performed better.

## Import recent watches

Use your own recent file. The fixed dates above can fall outside the live server’s 28-day window. For a fresh database, stop the example and start the server with `-v recommender-live:/data`. The importer uses `http://127.0.0.1:8787` unless you set `BASE_URL`.

With the project’s `API_KEY` set, run `pnpm run import history.jsonl` from the repository root. To train after a successful import, set the matching `ADMIN_KEY` and run `TRAIN=1 pnpm run import history.jsonl` instead.

Each file can contain up to 100,000 distinct event IDs. The CLI checks the entire file before contacting the server and sends a snapshot of the validated rows. All watches must fall within the 28-day window. Repeated IDs with the same watch count as duplicates. Conflicting IDs stop the import.

Each successful write counts toward your limits and remains saved if a later request fails. To resume, append the reported one-based line and SHA-256 to the original command, for example `pnpm run import history.jsonl 42 <sha256>`. Replace `<sha256>` with the printed digest. Keep the original file byte-for-byte unchanged. Passing only the line number still works but skips the checksum comparison.

After importing, [check usage and model status](../operations/#check-the-running-project). If training fails after the import, check the event count before you retry training.
