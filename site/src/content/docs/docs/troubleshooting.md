---
title: Troubleshooting
description: Resolve empty recommendations, missing models, rejected watches and Docker startup problems.
---

Start with [`GET /admin/status`](../operations/#check-the-running-project). For a failed request, keep the HTTP status, `code` and `requestId`. Remove keys and viewer data from logs and bug reports.

## Empty results

HTTP 200 with `strategy: "empty"` means no candidate qualified. A short list is also valid.

1. On a new project, [set a starter list](../#seed-a-starter-list). Seeding replaces the entire list.
2. Request recommendations for a fresh test viewer on a test database. If they receive items, check the original viewer’s last 28 days of watches.
3. Check whether every candidate was watched or blocked. Add an unseen, active item to the starter list or wait for popularity to refresh.

## No personalized results

| What you see                                  | What to check                                                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `personalized: false`                         | Training is off. [Evaluate](../data/) before enabling it with `POST /admin/train`.                                              |
| `personalized: true` and `modelVersion: null` | Training needs two unblocked watches from one viewer in the last 28 days. A model can also expire or be cleared by a deletion.  |
| A model version and `strategy: "popular"`     | The model has no eligible match for this viewer. [Try the known watch sequence](../#verify-personalization) on a fresh project. |

## Rejected requests

- **401**. Check the `Authorization: Bearer` header. If you opened a new terminal, reload the original key before retrying.
- **403**. Use `API_KEY` for `/v1` and `ADMIN_KEY` for `/admin`. For `user_deleted` or `item_blocked`, stop sending requests for that ID.
- **400**. For `invalid_timestamp`, include the time zone and check the server clock. Watches must be less than 28 days old and no more than five minutes ahead. For `invalid_request`, check the JSON fields and content type.

See the [full error table](../api/#errors) for payload limits and temporary failures.

## Conflicting retries

HTTP 409 with `idempotency_conflict` means an ID was reused with different inputs. For a watch, resend the original viewer, video and timestamp with the same `eventId`. For a recommendation, keep the viewer, limit and `Idempotency-Key` unchanged. Use fresh IDs for genuinely new operations.

## Docker will not start

Run `docker ps -a` to check for an existing container or a port conflict. If another service uses port 8787, change the host port to `127.0.0.1:8790:8787` and update the URL in your requests.

If the example exits immediately, start it again without `-d` to read the startup error. Check that the two keys are distinct and the volume is writable.

## Missing history after restart

Check the volume name and `DB_PATH` against the original settings. Stop writes to an unexpected empty database. Reconnect the original volume or [restore a verified backup](../operations/#back-up-and-rehearse-a-restore) to a new file.
