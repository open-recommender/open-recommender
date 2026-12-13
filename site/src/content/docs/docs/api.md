---
title: API reference
description: Track watches and get recommendations from a self-hosted OpenRecommender instance.
---

The [quickstart](../) runs at `http://127.0.0.1:8787`. Use HTTPS remotely. Keep both keys on your server.

| Routes   | Authorization header                | Body limit |
| -------- | ----------------------------------- | ---------- |
| `/v1`    | `Authorization: Bearer <API_KEY>`   | 8 KiB      |
| `/admin` | `Authorization: Bearer <ADMIN_KEY>` | 1 MiB      |

Send `Content-Type: application/json` with request bodies. Use only fields in the [OpenAPI specification](https://github.com/open-recommender/open-recommender/blob/main/openapi.yaml). Every response includes a unique `requestId`.

IDs are case-sensitive strings of 1–128 UTF-8 bytes without NUL characters. Use pseudonymous viewer IDs. Keep names, email addresses and credentials out of events.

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

Replace `watchedAt` with the actual watch time in RFC 3339 format with a time zone. It must be less than 28 days old and at most five minutes ahead. Future watches use the receipt time. The server orders watches by millisecond, breaking ties by `eventId`.

Give each playback, including a replay, an `eventId` unique within the project.

- **201** returns `duplicate: false`. The next recommendation excludes the item.
- **200** returns `duplicate: true` for an identical retry within 28 days of receipt. Usage stays unchanged.
- **409** means the same ID was reused with a different viewer, item or timestamp during that window.

## Recommend videos

`POST /v1/recommendations`

```json
{ "userId": "u7", "limit": 10 }
```

The optional `limit` accepts integers from 1 to 50 and defaults to 10. To count a request only once in 24 hours, send a unique `Idempotency-Key` header of 1–128 printable ASCII characters excluding spaces and commas. Reuse the key, viewer and limit on retries. Results can change with new watches and blocks.

HTTP 200 can include fewer items than requested.

```json
{
  "items": ["film-B", "film-C"],
  "strategy": "seed",
  "modelVersion": null,
  "requestId": "8de0c77d-32db-4c65-881f-73533b3eef06"
}
```

Results exclude duplicates, blocked videos and everything the viewer watched in the last 28 days. The latest 20 watches guide personalization. Resolve titles, thumbnails and access rights in your catalog.

`strategy` describes the first item. Related videos (`personalized`) come first, then popular videos (`popular`), then the starter list (`seed`). If nothing qualifies, `items` is `[]` and `strategy` is `empty`.

In the [TypeScript SDK](../#optional-typescript-sdk), `track()` returns `{ eventId, duplicate }` and `recommend()` returns only the item IDs. Use HTTP directly for ranking details and admin operations.

## Admin operations

Set a separate `ADMIN_KEY` to enable these routes. All return HTTP 200 on success.

| Action                     | JSON body                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------- |
| `PUT /admin/seed`          | `{"items":["film-A","film-B"]}` replaces the starter list                               |
| `POST /admin/items/block`  | `{"itemId":"film-A"}` removes an item from recommendations                              |
| `POST /admin/users/delete` | `{"userId":"u7"}` deletes the viewer’s history and clears the model and popularity list |
| `POST /admin/train`        | No body. Enables personalization, trains and returns `modelVersion`                     |
| `DELETE /admin/model`      | No body. Disables personalization and keeps watches, popularity and the starter list    |
| `GET /admin/status`        | No body. Returns model status and usage                                                 |

Supply up to 1,000 unique starter IDs in display order. Send `{"items":[]}` to clear the list. Blocking immediately prevents recommendations, new watches and starter list entries for that item. Previously learned relationships can still affect other recommendations until the next training run. There is no unblock route.

After deletion, the server rejects watches and recommendations for that viewer ID for 28 days plus five minutes. Recorded usage stays counted.

New projects use popularity and the starter list. To build a model, at least one viewer must have two unblocked watches in the past 28 days. With less history, training still returns HTTP 200 with `modelVersion: null`.

Here’s a sample `GET /admin/status` response after the [personalization example](../#verify-personalization), skipping the optional SDK step.

```json
{
  "requestId": "7b061310-894b-46dc-b783-c91083efaccc",
  "personalized": true,
  "modelVersion": "v1",
  "trainedAt": "2026-12-13T00:05:00.000Z",
  "usage": { "events": 3, "recommendations": 2, "items": 3 }
}
```

`personalized` means training is enabled. A null `modelVersion` means no model is available. Usage counts events and recommendations for the current UTC month and all catalog items, including blocked ones.

The server refreshes seven-day popularity at startup, hourly and during training. With personalization enabled, changed data triggers retraining at the first maintenance check after seven days, or sooner if no model is available. Models expire after 28 days.

## Errors

Use the response `code` and `requestId` for diagnosis. The SDK retries a transient network failure or HTTP 502, 503 or 504 once. For manual retries across SDK calls, supply the original `eventId` and `watchedAt` or `idempotencyKey` and `limit` from the first call.

| HTTP status | What to do                                                                        |
| ----------- | --------------------------------------------------------------------------------- |
| 400 or 413  | Check inputs, timestamp and payload size                                          |
| 401         | Check the bearer token                                                            |
| 403         | Check key scope, deleted viewers and blocked items                                |
| 404         | Check the HTTP method and path                                                    |
| 409         | Restore the original request body or choose a new key for a new operation         |
| 429         | Check configured usage or catalog limits. Wait until `resetAt` when provided      |
| 503         | Retry `/v1` briefly with unchanged inputs. Check status before repeating training |
