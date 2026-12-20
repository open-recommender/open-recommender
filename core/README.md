# @open-recommender/core

Train once and recommend locally in Node.js with a bundled Rust/Wasm engine. No server, database, or API key is required.

Use Node.js 26.15 or later. [Build the package from source](https://open-recommender.github.io/open-recommender/embedded/#nodejs) while registry publication is pending. In your app directory, install the archive and run the example as an ES module.

```sh
npm install --offline ./open-recommender-core-1.0.0.tgz
```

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

## Save and restore

The model can be saved as a portable, versioned binary shared between Node.js and Rust. The byte API accepts snapshots up to 512 MiB. Prefer streaming file I/O for large models. File I/O supports up to 512 MiB with `save` and `load` in Node.js and Python, or `write_to` and `read_from` in Rust. Use a new path for each save and await `Recommender.load(path)` in Node.js. The format includes a SHA-256 checksum for integrity, not authentication. Deserialize only files from trusted sources. The binary does not contain viewer histories; retain those separately for queries and retraining.

```js
import { readFile, writeFile } from 'node:fs/promises'
import { Recommender } from '@open-recommender/core'

const model = await Recommender.fit([
  ['A', 'B'],
  ['A', 'C'],
])
try {
  const bytes = model.serialize() // Uint8Array
  await writeFile('model.bin', bytes)
} finally {
  model.dispose()
}

const restored = await Recommender.deserialize(await readFile('model.bin'))
try {
  console.log(restored.recommend(['A'], { limit: 2 }))
} finally {
  restored.dispose()
}
```

[Guide](https://open-recommender.github.io/open-recommender/embedded/) · [Source](https://github.com/open-recommender/open-recommender)
