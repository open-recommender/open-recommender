import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { Recommender } from '@open-recommender/core'

const model = await Recommender.fit([
  ['A', 'B'],
  ['A', 'C'],
])
try {
  const picks = model.recommend(['A'], { limit: 2 })
  assert.deepEqual(picks, ['C', 'B'])
  assert.deepEqual(model.recommend(['A'], { excluded: ['C'] }), ['B'])
  if (process.argv[2] === 'export') await writeFile('node.pctm', model.serialize())
  if (process.argv[2] === 'verify') {
    const restored = await Recommender.deserialize(await readFile('rust.pctm'))
    try {
      assert.deepEqual(restored.recommendWithScores(['A']), model.recommendWithScores(['A']))
    } finally {
      restored.dispose()
    }
  }
  process.stdout.write(JSON.stringify(picks) + '\n')
} finally {
  model.dispose()
}
