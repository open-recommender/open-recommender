# OpenRecommender SDK

Use `@open-recommender/sdk` in a Node.js backend to send watch events and get ranked video IDs from your [OpenRecommender server](https://open-recommender.github.io/open-recommender/). Keep the project’s API key on the server and use pseudonymous viewer IDs.

## Install

In your app directory, download and verify the [v0.1.0 release package](https://github.com/open-recommender/open-recommender/releases/tag/v0.1.0) using curl and shasum.

```sh
release=https://github.com/open-recommender/open-recommender/releases/download/v0.1.0
curl -fLO "$release/sdk.tgz" &&
  curl -fLO "$release/SHA256SUMS" &&
  grep '  sdk\.tgz$' SHA256SUMS | shasum -a 256 -c - &&
  npm install ./sdk.tgz
```

To build from source, run these commands in the repository root with Node.js 26.15 and pnpm 12.29. Copy the resulting `sdk.tgz` into your app directory and run `npm install ./sdk.tgz` there.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @open-recommender/sdk pack --out "$PWD/sdk.tgz"
```

## Record a watch and recommend videos

Set `BASE_URL` and `API_KEY` in the backend process. Use an HTTPS address for remote servers. HTTP is allowed on `localhost`, `127.0.0.1` and `[::1]`.

```js
import { OpenRecommender, RecommendationError } from '@open-recommender/sdk'

const { BASE_URL: baseUrl, API_KEY: apiKey } = process.env
if (!baseUrl || !apiKey) throw new Error('Set BASE_URL and API_KEY')

const client = new OpenRecommender({ baseUrl, apiKey })

try {
  const watch = await client.track('viewer-42', 'film-A')
  const items = await client.recommend('viewer-42', { limit: 10 })
  console.log(watch.eventId, items)
} catch (error) {
  if (error instanceof RecommendationError) {
    console.error(error.status, error.code, error.requestId)
  }
  throw error
}
```

A watch excludes that video from the viewer’s next recommendation. Give a fresh project a [starter list](https://open-recommender.github.io/open-recommender/#seed-a-starter-list). The result is empty when no videos qualify.

## Options and retries

The constructor also accepts `timeoutMs` (5,000 milliseconds per attempt by default) and a custom `fetch` implementation.

| Method                            | Options                                                               | Returns                  |
| --------------------------------- | --------------------------------------------------------------------- | ------------------------ |
| `track(userId, itemId, options?)` | `eventId` defaults to a UUID and `watchedAt` to the current UTC time. | `{ eventId, duplicate }` |
| `recommend(userId, options?)`     | `limit` defaults to 10 and `idempotencyKey` to a UUID.                | `string[]`               |

The SDK automatically retries a transient transport error or HTTP 502, 503 or 504 once with the same inputs. For retries across jobs or processes, set and save the options before the first attempt.

- Reuse `userId`, `itemId`, `eventId` and `watchedAt` for the same watch. The server counts identical events once for 28 days after receipt. Changing the payload for an existing `eventId` returns HTTP 409.
- Reuse `userId`, `limit` and `idempotencyKey` to count a recommendation request once in 24 hours. The returned list can change as viewing history changes.

`RecommendationError` provides `status` and `code`, with `requestId` and `resetAt` when the response includes them. Transport errors can surface as the original exception. Use the [REST API](https://open-recommender.github.io/open-recommender/api/) for admin operations or to get the recommendation strategy and model version.
