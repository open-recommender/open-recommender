import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createApp } from '../api/app.ts'
import { fit } from '../api/ranking.ts'
import { openSqlite } from '../api/sqlite.ts'
import { Pctm } from '../engine/dist/engine.js'
import { loadEngine } from '../runtime/engine.ts'
import fixture from '../benchmarks/pctm-fixture.json' with { type: 'json' }

const engine = loadEngine(readFileSync('engine/dist/engine_bg.wasm'))
const { histories, expected } = fixture

void test('all published PCTM profiles reproduce the reference through the serving functions', () => {
  const history = histories[0]
  assert.ok(history)
  const counts = new Map<string, number>()
  for (const item of histories.flat()) counts.set(item, (counts.get(item) ?? 0) + 1)
  for (const profile of ['beauty', 'sports', 'toys', 'ml1m', 'ml20m'] as const) {
    using model = Pctm.fit(JSON.stringify({ histories, profile }))
    const scored = model.rank(JSON.stringify({ history, limit: 10, withScores: true }))
    assert.deepEqual(
      JSON.parse(scored),
      expected[profile].map((id, i) => [id, fixture.scores[profile][i]]),
    )
    const { rows, frequencies } = engine.train({ histories, minSupport: 1, width: 0, profile })
    assert.deepEqual(
      frequencies,
      rows.map(([id]) => counts.get(id)),
    )
    const query: Parameters<typeof engine.rank>[0] = {
      history,
      rows: rows.filter(([source]) => history.includes(source)),
      pctm: { profile, catalog: [...counts].toReversed() },
      popular: [],
      seed: [],
      excluded: [],
      limit: 10,
    }
    assert.deepEqual(engine.rank(query), { strategy: 'personalized', items: expected[profile] })
    assert.throws(() => engine.rank({ ...query, rows: query.rows.slice(1) }))
    assert.throws(() => engine.rank({ ...query, seed: ['outside'] }))
    assert.throws(() => engine.train({ histories, minSupport: 1, width: 100, profile }))
  }
})

void test('transition evidence uses the same float32 logarithm as the Linux reference', () => {
  // Seven 0 → 1 transitions, six items. Spotify's smoothed_log_evidence
  // gives float32 0x3e7cc8e4. Rounding a float64 logarithm produces a different bit.
  const pairs = Array.from({ length: 7 }, () => ['0', '1'])
  const { rows } = engine.train({
    histories: [['0'], ...pairs, ['2'], ['3'], ['4'], ['5']],
    minSupport: 1,
    width: 0,
    profile: 'ml1m',
  })
  assert.deepEqual(
    rows.flatMap(([, edges]) => edges),
    [['1', Math.fround(0.24686009)]],
  )
})

void test('the HTTP API matches the reference on the same synthetic watches', async (t) => {
  const now = Date.now()
  const store = openSqlite({ engine, path: ':memory:' })
  t.after(store.close)
  const app = createApp({ store, apiKey: 'viewer', adminKey: 'admin', now: () => now })
  async function post(path: string, body?: object) {
    return app.request(path, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + (path.startsWith('/admin/') ? 'admin' : 'viewer'),
        'content-type': 'application/json',
      },
      body: JSON.stringify(body ?? {}),
    })
  }
  const writes = histories.flatMap((history, user) =>
    history.map((itemId, i) =>
      post('/v1/events', {
        eventId: user + '-' + i,
        userId: String(user),
        itemId,
        occurredAt: new Date(now - 1000 + i).toISOString(),
      }),
    ),
  )
  for (const write of await Promise.all(writes)) assert.equal(write.status, 201)
  assert.equal((await post('/admin/train')).status, 200)
  const response = await post('/v1/recommendations', { userId: '0', limit: 10 })
  assert.equal(response.status, 200)
  const body: unknown = await response.json()
  assert.ok(body !== null && typeof body === 'object' && 'requestId' in body)
  assert.equal(typeof body.requestId, 'string')
  assert.deepEqual(body, {
    requestId: body.requestId,
    items: expected.ml1m,
    strategy: 'personalized',
    modelVersion: 'v1',
  })
})

void test('training rejects a missing source or a wrong event total before publication', () => {
  const events = ['a', 'b', 'a'].map((item) => ({ userId: 'u', item }))
  for (const [second, count] of [
    ['outside', 1],
    ['b', 2],
    ['a', 1],
  ] as const) {
    assert.throws(
      () =>
        fit(
          {
            ...engine,
            train: () => ({
              rows: [
                ['a', []],
                [second, []],
              ],
              frequencies: [2, count],
            }),
          },
          events,
        ),
      { code: 'unavailable' },
    )
  }
})
