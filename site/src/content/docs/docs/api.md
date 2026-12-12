---
title: API reference
description: Track watches and get recommendations from a self-hosted OpenRecommender instance.
---

Send `Content-Type: application/json` and `Authorization: Bearer <API_KEY>`. Use case-sensitive IDs of 1–128 UTF-8 bytes without NUL characters. Send pseudonymous viewer IDs and opaque event IDs. Keep email addresses, names and credentials out of your event data.

The repository’s `openapi.yaml` describes all eight operations. JSON bodies can be up to 8 KiB for `/v1` and 1 MiB for `/admin`. Use only the documented fields.

## Record a watch

`POST /v1/events`

```json
{
  "eventId": "play-981",
  "userId": "u7",
  "itemId": "film-A",
  "watchedAt": "2026-12-13T00:00:00.000Z"
}
```

Replace the timestamp with the actual watch time. Use RFC 3339 with a time zone, newer than 28 days and at most five minutes in the future. Times compare at millisecond precision. Near-future watches use the receipt time for ordering. Send one event per meaningful watch. Replays use new event IDs.

- A new event returns HTTP 201, `duplicate: false` and a request ID.
- Retrying the same event within 28 days of receipt returns HTTP 200 and `duplicate: true`. Preserve the original ID and timestamp on every retry.
- Reusing an event ID with different content returns HTTP 409.

## Recommend videos

`POST /v1/recommendations`

```json
{ "userId": "u7", "limit": 10 }
```

The default limit is 10. Accepted limits range from 1 to 50. Add a unique `Idempotency-Key` header to retry a request without counting it twice within 24 hours. Use 1–128 printable ASCII characters without spaces or commas. Keep the viewer and limit unchanged on retries. The latest history and blocked items can still change the result.

```json
{
  "items": ["film-B", "film-C"],
  "strategy": "seed",
  "modelVersion": null,
  "requestId": "8de0c77d-32db-4c65-881f-73533b3eef06"
}
```

The response contains unique, active IDs. A shorter list is valid. The source of the first video determines `strategy`. Related candidates (`personalized`) come first, followed by popular videos (`popular`) and the configured starter list (`seed`). If no eligible candidates remain, `items` is empty and the strategy is `empty`.

Resolve titles, thumbnails and access rights in your own catalog before displaying the row.

## Admin operations

Use `Authorization: Bearer <ADMIN_KEY>`. Only trusted server-side tooling should make these requests.

| Action                     | JSON body                                                                                |
| -------------------------- | ---------------------------------------------------------------------------------------- |
| `PUT /admin/seed`          | `{"items":["film-A","film-B"]}` replaces the starter list                                |
| `POST /admin/items/block`  | `{"itemId":"film-A"}` removes an item from recommendations                               |
| `POST /admin/users/delete` | `{"userId":"u7"}` removes a viewer’s data and invalidates the model                      |
| `POST /admin/train`        | No body. Enables personalization for this project and builds a model from recent watches |
| `DELETE /admin/model`      | No body. Disables personalization and returns to popularity and the starter list         |
| `GET /admin/status`        | No body. Returns model status and usage                                                  |

Supply up to 1,000 unique starter IDs. An empty array clears the list. Blocking also prevents new watches for the item. A viewer deletion prevents new events and recommendations for that ID during replay protection. Usage already recorded stays counted.

New projects use popularity and starter lists. To test personalization, record several viewers watching A then B, run training, and record A for a new viewer. Ask for recommendations for that viewer. B should appear before fallback videos if eligible.

In the status response, `personalized` indicates whether training is enabled. A null `modelVersion` means there is no usable model yet, even if training is enabled. Usage includes monthly watches and recommendations in UTC and the current catalog size.

## Errors

Use the response `code` and `requestId` for diagnosis.

| HTTP status | What to do                                                                |
| ----------- | ------------------------------------------------------------------------- |
| 400 or 413  | Check inputs, timestamp and payload size                                  |
| 401 or 403  | Check credentials, key scope, and user or item eligibility                |
| 409         | Restore the original request body or choose a new key for a new operation |
| 429         | Review usage. Wait until `resetAt` when provided                          |
| 503         | Retry briefly with the original request identifiers                       |
