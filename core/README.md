# @open-recommender/core

Train once and recommend locally in Node.js with a bundled Rust/Wasm engine. No server, database, or API key is required.

Install the built tarball with `npm install ./open-recommender-core-0.2.0.tgz`. Run this as an ES module.

```js
import { Recommender } from '@open-recommender/core'

const model = await Recommender.fit([
  ['A', 'B'],
  ['A', 'C'],
])
try {
  const next = model.recommend(['A'], { limit: 2 }) // ['C', 'B']
  const scored = model.recommendWithScores(['A'], { excluded: ['C'] })
} finally {
  model.dispose()
}
```

Each history belongs to one viewer, oldest first. IDs must occupy 1–128 UTF-8 bytes. The default profile is `ml1m`. Pass `ml20m`, `beauty`, `sports`, or `toys` as the second argument to fit a different profile. Queries return up to 1–50 items (default 10) and exclude all provided watches and exclusions. Scores are ranking values, not probabilities.

Keep the model in memory across requests. Calls use the current thread, including training after Wasm loads. Move heavy work to a worker thread. Keep your own histories and fit again to refresh the model. Only use trusted training input within your memory budget.

[Guide](https://open-recommender.github.io/open-recommender/embedded/) · [Source](https://github.com/open-recommender/open-recommender)
