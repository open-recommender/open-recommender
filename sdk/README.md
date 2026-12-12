# OpenRecommender SDK

A server-side TypeScript client for the [OpenRecommender API](https://github.com/open-recommender/open-recommender). Keep the API key on your server. It cannot perform admin operations.

Install the local development package in your app with `npm install /path/to/sdk.tgz`. To create it from a source checkout, run `pnpm --filter @open-recommender/sdk pack --out "$PWD/sdk.tgz"` after installing the workspace dependencies. The package is not yet published to npm.

```js
import { OpenRecommender } from '@open-recommender/sdk'

const client = new OpenRecommender({
  baseUrl: process.env.BASE_URL,
  apiKey: process.env.API_KEY,
})
await client.track('viewer-42', 'film-A')
const items = await client.recommend('viewer-42', { limit: 10 })
console.log(items)
```

Use HTTPS or a loopback HTTP address. Send pseudonymous viewer IDs. A watch removes that video from the viewer’s next recommendation. Provide a starter list on a fresh project. If all available videos were watched or blocked, the result can be empty.

For a retry after losing the response, pass the same `{ eventId, watchedAt }` to `track` or the same `{ idempotencyKey, limit }` to `recommend`. Keep all inputs unchanged. The SDK retries a transient transport error or HTTP 502, 503 or 504 once. A `RecommendationError` exposes `status`, `code`, and when provided, `requestId` and `resetAt`. A repeated recommendation can return a different list as viewing history changes.
