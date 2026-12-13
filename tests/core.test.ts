import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Recommender } from '@open-recommender/core'
import fixture from '../benchmarks/pctm-fixture.json' with { type: 'json' }

void test('embedded reuses a model without retaining a viewer across calls', async () => {
  const [first, second] = await Promise.all([
    Recommender.fit([
      ['A', 'B'],
      ['A', 'C'],
    ]),
    Recommender.fit([['A', 'D']]),
  ])
  try {
    assert.deepEqual(first.recommend(['A']), ['C', 'B'])
    assert.deepEqual(first.recommend(['A'], { excluded: ['C'] }), ['B'])
    assert.deepEqual(first.recommend(['A', 'B', 'C']), [])
    assert.deepEqual(first.recommend(['A'], { limit: 1 }), ['C'])
    assert.deepEqual(second.recommend(['A']), ['D'])
    assert.throws(() => first.recommend(['A'], { limit: 51 }), Error)
    assert.throws(() => first.recommend(['A'], { limit: 0 }), Error)
    assert.throws(() => first.recommend(['']), Error)
    assert.deepEqual(first.recommend(['A']), ['C', 'B'])
    first.dispose()
    assert.throws(() => first.recommend(['A']), /disposed/)
    assert.throws(() => first.recommendWithScores(['A']), /disposed/)
    assert.deepEqual(second.recommend(['A']), ['D'])
  } finally {
    first.dispose()
    second.dispose()
  }
})

void test('embedded rejects malformed histories', async () => {
  await assert.rejects(Recommender.fit([['']]), Error)
  await assert.rejects(Recommender.fit([['한'.repeat(43)]]), Error)
})

void test('embedded matches the reference top ten and scores for every profile', async () => {
  const history = fixture.histories[0]
  assert.ok(history)
  const profiles = ['ml1m', 'ml20m', 'beauty', 'sports', 'toys'] as const
  await Promise.all(
    profiles.map(async (profile) => {
      const model = await Recommender.fit(fixture.histories, profile)
      try {
        const expected = fixture.expected[profile]
        assert.deepEqual(model.recommend(history), expected)
        assert.deepEqual(
          model.recommendWithScores(history),
          expected.map((id, i) => [id, fixture.scores[profile][i]]),
        )
      } finally {
        model.dispose()
      }
    }),
  )
})
