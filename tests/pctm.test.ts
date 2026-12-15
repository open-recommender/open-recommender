import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createApp } from '../api/app.ts'
import { signWith } from '../api/policy.ts'
import { fit, readEdges } from '../api/ranking.ts'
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

for (const profile of ['ml1m', 'ml20m', 'toys', 'sports', 'beauty'] as const) {
  void test('HTTP training and ranking match the reference for ' + profile, async (t) => {
    const now = Date.now()
    const store = openSqlite({ engine: { ...engine, profile }, path: ':memory:' })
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
      items: expected[profile],
      strategy: 'personalized',
      modelVersion: 'v1',
    })
  })
}
void test('training rejects a missing source or a wrong event total before publication', () => {
  const events = ['a', 'b', 'a'].map((item) => ({ userId: 'u', item }))
  for (const [second, firstCount, count] of [
    ['outside', 2, 1],
    ['b', 2, 2],
    ['a', 2, 1],
    ['b', 1, 2],
  ] as const) {
    assert.throws(
      () =>
        fit(
          {
            ...engine,
            trainStorage: () => [
              '[]',
              '[]',
              JSON.stringify([
                ['a', firstCount],
                [second, count],
              ]),
            ],
          },
          events,
        ),
      { code: 'unavailable' },
    )
  }
})

void test('binary training preserves the catalogue and exact evidence from the JSON adapter', () => {
  const varied = Array.from({ length: 100 }, (_, i) =>
    Array.from({ length: 20 }, (_item, j) => String(((i + j * (1 + (i % 37))) % 100) + 1)),
  )
  for (const batch of [histories, varied, [['한글\n"\\', '😀', '😀'], ['solo']], [['a'], ['a']]]) {
    const { rows, frequencies } = engine.train({
      histories: batch,
      minSupport: 1,
      width: 0,
      profile: 'ml1m',
    })
    const events = batch.flatMap((items, user) =>
      items.map((item) => ({ userId: String(user), item })),
    )
    const result = fit(engine, events)
    const hash = signWith('storage-test')
    const catalog: [string, number][] = rows.map(([source], i) => [source, frequencies[i] ?? 0])
    assert.equal(result.payload, JSON.stringify(catalog))
    const counts = new Map(catalog)
    const restored = result.records.map(({ source, payload }) => {
      assert.ok(payload instanceof Uint8Array)
      const checksum = hash('ml1m-row', 1, source, payload)
      return [source, new Map(readEdges(hash, 1, { source, payload, checksum }, counts, catalog))]
    })
    assert.deepEqual(
      restored,
      rows.map(([source, edges]) => [source, new Map(edges)]),
    )
  }
  assert.deepEqual(fit(engine, []), { records: [], payload: '[]' })
  assert.throws(() => engine.trainStorage([['']]))
})

void test('storage training rejects incomplete frames before publishing', () => {
  for (const frame of [
    '[]',
    '[]\n[]\n[["a",1]]',
    '\n[["a",1]]',
    '[]\n[["a",0]]',
    '[]\n[["a",1.5]]',
  ]) {
    assert.throws(
      () => fit({ ...engine, trainStorage: () => frame.split('\n') }, [{ userId: 'u', item: 'a' }]),
      { code: 'unavailable' },
    )
  }
})
