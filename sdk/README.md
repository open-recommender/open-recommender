# OpenRecommender SDK

Use `@open-recommender/sdk` in a Node.js backend to send interaction events and get ranked item IDs from your [OpenRecommender server](https://open-recommender.github.io/open-recommender/). Keep the project’s API key on the server and use pseudonymous user IDs.

Upgrade the HTTP server to v0.6.0 before using this client. It sends `occurredAt` even when called with the legacy option.

## Install

Use Node.js 26.15 or later. Install from npm after the package is published.

```sh
npm install @open-recommender/sdk@0.6.0
```

To install from a local release archive, run `npm install --offline ./open-recommender-sdk-0.6.0.tgz`. If you downloaded the server release's `sdk.tgz`, verify it using the release's `SHA256SUMS` and install with `npm install --offline ./sdk.tgz`.

To build a tarball from source, run these commands from the repository root.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @open-recommender/sdk pack --out "$PWD/sdk.tgz"
```

## Record an interaction and recommend items

Set `BASE_URL` and `API_KEY` in the backend process. Use an HTTPS address for remote servers. HTTP is allowed on `localhost`, `127.0.0.1` and `[::1]`.

```js
import { OpenRecommender, RecommendationError } from '@open-recommender/sdk'

const { BASE_URL: baseUrl, API_KEY: apiKey } = process.env
if (!baseUrl || !apiKey) throw new Error('Set BASE_URL and API_KEY')

const client = new OpenRecommender({ baseUrl, apiKey })

try {
  const event = await client.track('user-42', 'item-A')
  const items = await client.recommend('user-42', { limit: 10 })
  console.log(event.eventId, items)
} catch (error) {
  if (error instanceof RecommendationError) {
    console.error(error.status, error.code, error.requestId)
  }
  throw error
}
```

An interaction excludes that item from the user’s next recommendation. Give a fresh project a [starter list](https://open-recommender.github.io/open-recommender/#seed-a-starter-list). The result is empty when no items qualify.

## Options and retries

The constructor also accepts `timeoutMs` (5,000 milliseconds per attempt by default) and a custom `fetch` implementation.

| Method                            | Options                                                                | Returns                  |
| --------------------------------- | ---------------------------------------------------------------------- | ------------------------ |
| `track(userId, itemId, options?)` | `eventId` defaults to a UUID and `occurredAt` to the current UTC time. | `{ eventId, duplicate }` |
| `recommend(userId, options?)`     | `limit` defaults to 10 and `idempotencyKey` to a UUID.                 | `string[]`               |

`watchedAt` is a deprecated alias for `occurredAt`. Pass at most one timestamp option.

The SDK automatically retries a transient transport error or HTTP 502, 503 or 504 once with the same inputs. For retries across jobs or processes, set and save the options before the first attempt.

- Reuse `userId`, `itemId`, `eventId` and `occurredAt` for the same interaction. The server counts identical events once for 28 days after receipt. Changing the payload for an existing `eventId` returns HTTP 409.
- Reuse `userId`, `limit` and `idempotencyKey` to count a recommendation request once in 24 hours. The returned list can change as interaction history changes.

`RecommendationError` provides `status` and `code`, with `requestId` and `resetAt` when the response includes them. Transport errors can surface as the original exception. Use the [REST API](https://open-recommender.github.io/open-recommender/api/) for admin operations or to get the recommendation strategy and model version.
