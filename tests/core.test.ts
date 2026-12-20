import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

void test('snapshots restore every profile and survive disposal of the original', async () => {
  const history = fixture.histories[0]
  assert.ok(history)
  const profiles = ['ml1m', 'ml20m', 'beauty', 'sports', 'toys'] as const
  await Promise.all(
    profiles.map(async (profile) => {
      const model = await Recommender.fit(fixture.histories, profile)
      const expected = model.recommendWithScores(history)
      const bytes = model.serialize()
      model.dispose()
      assert.throws(() => model.serialize(), /disposed/)
      const restored = await Recommender.deserialize(Buffer.from(bytes))
      try {
        assert.deepEqual(restored.serialize(), bytes)
        assert.deepEqual(restored.recommendWithScores(history), expected)
        await assert.rejects(Recommender.deserialize(bytes.subarray(1)), Error)
        bytes.fill(0)
        await assert.rejects(Recommender.deserialize(bytes), Error)
        assert.deepEqual(restored.recommend(history), fixture.expected[profile])
      } finally {
        restored.dispose()
      }
    }),
  )
  await assert.rejects(Recommender.deserialize(new Uint8Array(512 * 1024 * 1024 + 1)), RangeError)
})

void test('v1 bytes remain readable when the encoder changes', async () => {
  // ml1m histories A → B and A → C, frozen at the first snapshot release.
  const snapshot = Buffer.from(
    '5043544d010003000000014183e858bf02000000010000001e39a23c020000001e39a23c0143895aa0bf000000000142895aa0bf00000000c6e94b20c2b14d37756b217f295ee920fe2042895c32681ac8eb84efece6813b',
    'hex',
  )
  const model = await Recommender.deserialize(snapshot)
  try {
    assert.deepEqual(model.recommend(['A']), ['C', 'B'])
    assert.deepEqual(Buffer.from(model.serialize()), snapshot)
  } finally {
    model.dispose()
  }
})

void test('v1 reads a v0.23 ml1m snapshot without retraining', async () => {
  // Exported by @open-recommender/core 0.5.4 at 417901b from [[A,B],[A,C]].
  const bytes = Buffer.from(
    'UENUTQEAAwAAAAFBg+hYvwIAAAABAAAAHjmiPAIAAAAeOaI8AUOJWqC/AAAAAAFCiVqgvwAAAADG6UsgwrFNN3VrIX8pXukg/iBCiVwyaBrI64Tv7OaBOw==',
    'base64',
  )
  const model = await Recommender.deserialize(bytes)
  try {
    assert.deepEqual(model.recommendWithScores(['A']), [
      ['C', 0.5209078],
      ['B', 0.5209078],
    ])
    assert.deepEqual(Buffer.from(model.serialize()), bytes)
  } finally {
    model.dispose()
  }
})

void test('streamed files use v1 bytes and reject corruption and overwrite', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pctm-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const path = join(dir, 'model')
  using model = await Recommender.fit(fixture.histories, 'ml20m')
  model.save(path)
  assert.throws(() => {
    model.save(path)
  })
  const bytes = readFileSync(path)
  assert.deepEqual(new Uint8Array(bytes), model.serialize())
  using loaded = await Recommender.load(path)
  assert.deepEqual(loaded.serialize(), model.serialize())
  bytes.writeUInt8(bytes.readUInt8(10) ^ 1, 10)
  writeFileSync(path, bytes)
  await assert.rejects(Recommender.load(path))
})

await test('embedded rejects mistyped exclusions and fractional limits', async () => {
  using model = await Recommender.fit([['A', 'B']])
  const options = { limit: 1, exclude: ['B'] }
  assert.throws(() => model.recommend(['A'], options), /exclude.*excluded/)
  assert.throws(() => model.recommendWithScores(['A'], { limit: 1.5 }), RangeError)
})
