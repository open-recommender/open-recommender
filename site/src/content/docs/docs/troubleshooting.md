---
title: Troubleshooting
description: Diagnose a self-hosted OpenRecommender server and verify fixes for empty results, missing models, rejected requests and Docker startup failures.
---

If the server never started, jump to [Docker startup](#docker-will-not-start). If it’s running, check status or choose the symptom you see.

- [The list is empty](#empty-results)
- [Recommendations aren’t personalized](#no-personalized-results)
- [The server rejected a request](#rejected-requests) · [A retry returns 409](#conflicting-retries)
- [History appears missing after a restart](#missing-history-after-restart)

**First status check.** The curl command uses a local server on port 8787 and a Bash or Zsh terminal. Use the server’s HTTPS URL for a remote project. Run it in the terminal that started the server or load the same `ADMIN_KEY` from your secret manager. If you started without an admin key, set a distinct admin key and restart with the original database.

```sh
curl -sS -w '\nHTTP %{http_code}\n' http://127.0.0.1:8787/admin/status \
  -H "Authorization: Bearer $ADMIN_KEY"
```

HTTP 200 confirms admin access. Check `personalized`, `modelVersion` and `usage`. If the connection fails, check the host and port or [inspect the container](#docker-will-not-start). For an HTTP error, keep the status, `code` and `requestId`. Remove keys and viewer data from reports.

## Empty results

HTTP 200 with `"items":[]` and `"strategy":"empty"` means no candidate qualified. The server can also return fewer videos than requested.

1. Check `modelVersion` in `GET /admin/status`. With an active model and viewer history in the last 28 days, only videos seen in training qualify. Remove watched and blocked items from that catalog. If none remain, collect watches of new videos and retrain.
2. Without a model or history, check the popularity and starter lists. Use a new test `userId` to try this path. Popularity refreshes hourly.

:::caution[Use a separate test database]
`PUT /admin/seed` replaces the entire starter list. The next two examples write test data and enable training. Keep them off your live project.
:::

The next block starts a separate Docker test server on port 8791. If you need the image, follow the image setup in the [API walkthrough](../api/). Keep this terminal open for the test. The new test keys are stored in `TEST_API_KEY` and `TEST_ADMIN_KEY`, so your existing shell keys stay available.

```sh
generate_test_key() {
  docker run --rm open-recommender:local node -p 'require("node:crypto").randomBytes(32).toString("hex")'
}
TEST_API_KEY=$(generate_test_key)
TEST_ADMIN_KEY=$(generate_test_key)
API_KEY="$TEST_API_KEY" ADMIN_KEY="$TEST_ADMIN_KEY" \
  docker run --rm -d --name recommender-test -p 127.0.0.1:8791:8787 \
    -e API_KEY -e ADMIN_KEY open-recommender:local

TEST_URL=http://127.0.0.1:8791
curl -fsS -w '\n' --retry 5 --retry-all-errors --retry-delay 1 \
  -H "Authorization: Bearer $TEST_ADMIN_KEY" "$TEST_URL/admin/status"
```

Check that the new test server reports `usage.items` as zero. In the same shell, set a starter list and request two videos.

```sh
curl -sS -w '\nHTTP %{http_code}\n' -X PUT "$TEST_URL/admin/seed" \
  -H "Authorization: Bearer $TEST_ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"items":["film-B","film-C"]}'

curl -sS -w '\nHTTP %{http_code}\n' "$TEST_URL/v1/recommendations" \
  -H "Authorization: Bearer $TEST_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"userId":"viewer","limit":2}'
```

Both requests should return HTTP 200. Look for `"items":["film-B","film-C"]` and `"strategy":"seed"` in the second response.

## No personalized results

Compare `GET /admin/status` with the recommendation response. `strategy` describes how the first video was selected.

| What you see                                                           | What to do                                                                                                                          |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `personalized: false`                                                  | Training is off. `POST /admin/train` enables it for the project. [Evaluate the results](../data/) before enabling it in production. |
| `personalized: true` and `modelVersion: null`                          | Check for watches of unblocked videos in the last 28 days and train again. The model can expire or be cleared by a viewer deletion. |
| Status shows a model version but the response says `popular` or `seed` | Check the viewer ID and confirm a watch was recorded for that viewer in the last 28 days.                                           |

On the fresh test server from [Empty results](#empty-results), record `film-A` for `viewer`. Have `peer` watch `film-A` → `film-C` → `film-B`. The event IDs order the watches with equal timestamps. Train once and repeat the recommendation.

```sh
OCCURRED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
record_watch() {
  curl -sS -w '\nHTTP %{http_code}\n' "$TEST_URL/v1/events" \
    -H "Authorization: Bearer $TEST_API_KEY" \
    -H "Content-Type: application/json" --data @- <<JSON
{"eventId":"$1","userId":"$2","itemId":"$3","occurredAt":"$OCCURRED_AT"}
JSON
}
record_watch play-1 viewer film-A
record_watch play-2 peer film-A
record_watch play-3 peer film-C
record_watch play-4 peer film-B

curl -sS -w '\nHTTP %{http_code}\n' -X POST "$TEST_URL/admin/train" \
  -H "Authorization: Bearer $TEST_ADMIN_KEY"

curl -sS -w '\nHTTP %{http_code}\n' "$TEST_URL/v1/recommendations" \
  -H "Authorization: Bearer $TEST_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"userId":"viewer","limit":2}'
```

Each new watch returns HTTP 201. Training should return `"modelVersion":"v1"`. HTTP 200 with `modelVersion: null` means training finished without a usable model. Check the watch responses before retrying.

For `viewer`, expect `"items":["film-C","film-B"]` and `"strategy":"personalized"`. Both candidates appeared once in training. `film-C` followed `film-A` more closely. If you started the disposable container, remove it when finished with `docker stop recommender-test`.

## Rejected requests

- **400** — For `invalid_timestamp`, include a time zone in `occurredAt` and check the server clock. Watches must be less than 28 days old and no more than five minutes ahead. For `invalid_request`, send `Content-Type: application/json`, remove unknown fields and check that `limit` is an integer from 1 to 50.
- **401** — Check the `Authorization: Bearer` header and reload the original key in this shell.
- **403** — For `forbidden`, use `API_KEY` for `/v1` and `ADMIN_KEY` for `/admin`. For `user_deleted` or `item_blocked`, stop sending requests for that ID.
- **413** — Keep request bodies within 8 KiB for `/v1` and 1 MiB for `/admin`.
- **503** — Retry briefly with the same inputs. An active model that fails an integrity check also returns 503. For persistent failures, check the database, `trainedAt` and `modelVersion` before retraining from retained watches.

A new watch returns HTTP 201 with `duplicate: false`. Recommendations and admin requests return HTTP 200. See the [error table](../api/#errors) for other codes.

## Conflicting retries

HTTP 409 with `idempotency_conflict` means you reused an ID with different inputs. Reserve new IDs for new operations.

- **Watch** — Resend the original `eventId`, `userId`, `itemId` and `occurredAt`. In the test above, rerun `record_watch play-1 viewer film-A` without resetting `OCCURRED_AT`. An identical retry within 28 days of receipt returns HTTP 200 with `duplicate: true`.
- **Recommendation** — Keep `Idempotency-Key`, `userId` and `limit` unchanged. Within 24 hours, an identical retry returns HTTP 200 without counting another request. New watches or blocks can change the results.

## Docker will not start

Run `docker ps -a` to look for a container with the same name and check the ports on running containers. If your start command reports that the port is already allocated, use a free host port. If port 8787 is busy, change the mapping to `-p 127.0.0.1:8790:8787` and use port 8790 in your requests.

If the container exits immediately, rerun your start command without `-d` to see the error. Check that `API_KEY` is set, the two keys are distinct and the data volume is writable. Repeat the status check and expect HTTP 200.

## Missing history after restart

`usage.events` and `usage.recommendations` reset each UTC month. A zero count alone does not prove data loss. Compare `usage.items` and a known viewer’s recommendations with the previous project.

If you opened an unexpected empty database, stop writes. Reconnect the original volume and check `DB_PATH`. Docker defaults to `/data/recommender.sqlite`. If the volume is gone, [restore a verified backup](../operations/#back-up-and-rehearse-a-restore) to a new file. Recheck status and recommendations before resuming traffic.

## Ask a coding assistant to help diagnose

Share the HTTP status and the response’s `code` and `requestId`. If you share logs, include the lines around the error and remove authorization headers, database URLs, and viewer data.

```text
My local OpenRecommender test server returned this error. Use the status and error code to identify what I should check first. Give me a status command or a check I can run on a separate test container before changing data or settings in the existing project.
```
