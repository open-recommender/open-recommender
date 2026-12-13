import assert from 'node:assert/strict'
import { Recommender } from '@open-recommender/core'

const model = await Recommender.fit([
  ['A', 'B'],
  ['A', 'C'],
])
try {
  const picks = model.recommend(['A'], { limit: 2 })
  assert.deepEqual(picks, ['C', 'B'])
  assert.deepEqual(model.recommend(['A'], { excluded: ['C'] }), ['B'])
  process.stdout.write(JSON.stringify(picks) + '\n')
} finally {
  model.dispose()
}
