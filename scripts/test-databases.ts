import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { openNetwork } from '../api/network.ts'
import { openSqlite } from '../api/sqlite.ts'
import { ApiError, DAY, RETENTION, type Limits, type Store } from '../api/store.ts'
import { loadEngine, type Engine } from '../runtime/engine.ts'

const run = randomUUID()
const engine = loadEngine(readFileSync(new URL('../engine/dist/engine_bg.wasm', import.meta.url)))
const now = Date.parse('2026-12-13T00:00:00Z')
const query = { userId: 'viewer', limit: 20, key: 'retry' }

function interaction(itemId: string, eventId = itemId, userId = query.userId, occurredAt = now) {
  return { itemId, eventId, userId, occurredAt }
}

type Database = Store & { maintain(now: number): void | Promise<void> }
type Network = Awaited<ReturnType<typeof openNetwork>>

async function connect(
  t: TestContext,
  projectId: string,
  options: { engine?: Engine; limits?: Limits } = {},
) {
  const url = process.env['TEST_DATABASE_URL']
  assert.ok(url, 'TEST_DATABASE_URL is required')
  const store = await openNetwork({ url, engine, projectId: `${run}-${projectId}`, ...options })
  assert.equal(await store.ready(), true)
  let active: Network | undefined = store
  async function close() {
    const current = active
    active = undefined
    await current?.close()
  }
  t.after(close)
  return { store, close }
}

async function exerciseRanking(store: Database) {
  const identities = ['A', 'A ', 'a', 'é', '\uE000', '𐀀']
  const candidates = identities.map((id) => `candidate-${id}`)
  await Promise.all([
    ...identities.flatMap((id) => [
      store.track(interaction(id, id, query.userId, now - 1), now),
      store.track(interaction(id, `guide-${id}`, id, now - 1), now),
      store.track(interaction(`candidate-${id}`, `candidate-${id}`, id), now),
    ]),
    store.track(interaction('blocked', 'blocked', 'mentor'), now),
  ])
  await store.seed(['seed', ...candidates], now)
  assert.deepEqual(await store.train(now), { modelVersion: 'v1' })
  await store.block('blocked', now)
  await Promise.all(
    Array.from({ length: 195 }, (_, i) =>
      Promise.resolve(store.track(interaction('new', `new-${i}`), now)),
    ),
  )
  const result = await store.recommend(query, now)
  assert.equal(result.modelVersion, 'v1')
  assert.equal(result.strategy, 'personalized')
  assert.deepEqual(new Set(result.items), new Set(candidates))
  assert.deepEqual(await store.recommend(query, now), result)
  await assert.rejects(async () => store.recommend({ ...query, limit: 1 }, now), {
    code: 'idempotency_conflict',
  })
  assert.equal((await store.status(now)).usage.recommendations, 1)
  return result
}

await test('PCTM matches SQLite through the 200-event boundary and exact UTF-8 IDs', async (t) => {
  const checkedEngine: Engine = {
    ...engine,
    rank(input, prepared) {
      assert.equal(input.pctm?.profile, 'ml1m')
      assert.deepEqual(input.history, [
        'A ',
        'a',
        'é',
        '\uE000',
        '𐀀',
        ...Array<string>(195).fill('new'),
      ])
      assert.deepEqual(
        new Set([...input.history, ...input.excluded]),
        new Set(['A', 'A ', 'a', 'é', '\uE000', '𐀀', 'blocked', 'new']),
      )
      assert.ok(prepared)
      return engine.rank(input, prepared)
    },
  }
  const sqlite = openSqlite({ path: ':memory:', engine: checkedEngine })
  t.after(sqlite.close)
  const { store } = await connect(t, 'ranking', { engine: checkedEngine })
  const expected = await exerciseRanking(sqlite)
  assert.deepEqual(expected, {
    items: [
      'candidate-\uE000',
      'candidate-A ',
      'candidate-𐀀',
      'candidate-a',
      'candidate-é',
      'candidate-A',
    ],
    strategy: 'personalized',
    modelVersion: 'v1',
  })
  assert.deepEqual(await exerciseRanking(store), expected)
})

await test('concurrent connections and reopening preserve quotas, retries, and tenant isolation', async (t) => {
  const limits = { events: 2, recommendations: 1, items: 4 }
  const [first, second] = await Promise.all([
    connect(t, 'quota', { limits }),
    connect(t, 'quota', { limits }),
  ])
  await first.store.seed(['seed'], now)
  const same = interaction('same')
  const replay = await Promise.all([first.store.track(same, now), second.store.track(same, now)])
  assert.deepEqual(
    replay.map(({ duplicate }) => duplicate).toSorted((a, b) => Number(a) - Number(b)),
    [false, true],
  )
  await assert.rejects(() => second.store.track({ ...same, itemId: 'changed' }, now), {
    code: 'idempotency_conflict',
  })

  const competing = await Promise.allSettled([
    first.store.track(interaction('other-1'), now),
    second.store.track(interaction('other-2'), now),
  ])
  assert.equal(competing.filter(({ status }) => status === 'fulfilled').length, 1)
  for (const result of competing) {
    if (result.status === 'rejected') {
      const error: unknown = result.reason
      assert.ok(error instanceof ApiError)
      assert.equal(error.code, 'quota_exceeded')
      assert.equal(error.resetAt, '2027-01-01T00:00:00.000Z')
    }
  }

  const recommendations = await Promise.all([
    first.store.recommend(query, now),
    second.store.recommend(query, now),
  ])
  assert.deepEqual(recommendations, [
    { items: ['seed'], strategy: 'seed', modelVersion: null },
    { items: ['seed'], strategy: 'seed', modelVersion: null },
  ])

  await Promise.all([first.close(), second.close()])
  const { store } = await connect(t, 'quota', { limits })
  const { store: other } = await connect(t, 'Quota', { limits })
  assert.deepEqual(await store.track(same, now), { duplicate: true })
  assert.deepEqual(await store.recommend(query, now), recommendations[0])
  assert.deepEqual((await store.status(now)).usage, { events: 2, recommendations: 1, items: 3 })
  await assert.rejects(() => store.recommend({ ...query, key: 'new' }, now), {
    code: 'quota_exceeded',
  })
  assert.deepEqual(await other.track(same, now), { duplicate: false })
  assert.deepEqual(await other.recommend(query, now), {
    items: [],
    strategy: 'empty',
    modelVersion: null,
  })
  await other.deleteUser(query.userId, now)
  await assert.rejects(() => other.track(same, now), { code: 'user_deleted' })
  assert.deepEqual(await store.recommend(query, now), recommendations[0])
  await store.maintain(now + RETENTION)
  assert.deepEqual((await store.status(now + RETENTION)).usage, {
    events: 0,
    recommendations: 0,
    items: 3,
  })
  await assert.rejects(() => store.track(same, now + RETENTION), { code: 'invalid_timestamp' })
})

await test('parallel recommendations count every success and respect blocks across connections', async (t) => {
  const first = await connect(t, 'parallel')
  const second = await connect(t, 'parallel')
  const request = { userId: query.userId, limit: 1, key: undefined }
  await first.store.seed(['a', 'b'], now)
  const replies = await Promise.all(
    Array.from({ length: 32 }, (_, i) =>
      (i % 2 === 0 ? first.store : second.store).recommend(request, now),
    ),
  )
  for (const reply of replies) assert.deepEqual(reply.items, ['a'])
  await second.store.block('a', now)
  assert.deepEqual((await first.store.recommend(request, now)).items, ['b'])
  assert.equal((await second.store.status(now)).usage.recommendations, 33)
})

await test('failed seed and rank operations roll back; deletion and disabling invalidate the model', async (t) => {
  const project = 'lifecycle'
  const brokenEngine: Engine = {
    ...engine,
    rank: () => ({ items: ['blocked'], strategy: 'seed' }),
  }
  const { store: broken } = await connect(t, project, {
    engine: brokenEngine,
    limits: { items: 3 },
  })
  await broken.seed(['seed'], now)
  await broken.block('blocked', now)
  await assert.rejects(() => broken.seed(['uncommitted', 'overflow'], now), {
    code: 'quota_exceeded',
  })
  await assert.rejects(() => broken.recommend(query, now), { code: 'unavailable' })
  await assert.rejects(
    () => broken.recommend({ userId: query.userId, limit: 1, key: undefined }, now),
    {
      code: 'unavailable',
    },
  )
  assert.deepEqual((await broken.status(now)).usage, { events: 0, recommendations: 0, items: 2 })

  const { store } = await connect(t, project)
  assert.deepEqual(await store.recommend({ ...query, limit: 1 }, now), {
    items: ['seed'],
    strategy: 'seed',
    modelVersion: null,
  })
  const late = interaction('seed', 'late', query.userId, now - 22 * DAY)
  await store.track(late, now)
  await store.track(interaction('candidate', 'guide', 'guide'), now)
  assert.deepEqual(await store.train(now), { modelVersion: 'v1' })
  assert.deepEqual(await store.recommend({ ...query, limit: 1 }, now), {
    items: ['candidate'],
    strategy: 'personalized',
    modelVersion: 'v1',
  })
  const refresh = now + 7 * DAY
  await store.maintain(refresh)
  assert.deepEqual(await store.track(late, refresh), { duplicate: true })
  assert.equal((await store.status(refresh)).modelVersion, 'v2')

  // Expired and deleted recommendation receipts both allow the key to be reused.
  await store.recommend(query, refresh)
  await store.deleteUser(query.userId, refresh)
  await store.recommend({ ...query, userId: 'guide' }, refresh)
  await assert.rejects(() => store.recommend(query, refresh), { code: 'user_deleted' })
  assert.equal((await store.status(refresh)).modelVersion, null)

  await store.disableModel()
  await store.maintain(refresh + DAY)
  assert.partialDeepStrictEqual(await store.status(refresh + DAY), {
    personalized: false,
    modelVersion: null,
    trainedAt: null,
  })
  const released = refresh + RETENTION + DAY
  await store.maintain(released)
  await store.track(interaction('seed', 'released', query.userId, released), released)
})

async function exercisePopularity(store: Database) {
  const cutoff = now - 7 * DAY
  const leading = interaction('leading', 'leading', 'guide', cutoff + 1)
  await Promise.all([
    store.track(leading, now),
    store.track(interaction('leading', 'leading-2', 'guide'), now),
    store.track(interaction('A', 'A', 'guide', cutoff + 1), now),
    store.track(interaction('A ', 'A ', 'guide'), now),
    store.track(interaction('é', 'é', 'guide'), now),
    store.track(interaction('boundary', 'boundary', 'guide', cutoff), now),
    store.track(interaction('seen', 'seen', query.userId), now),
  ])
  await store.seed(['seed', 'A ', 'seen'], now)
  await store.maintain(now)
  const result = await store.recommend(query, now)
  await store.block(leading.itemId, now)
  assert.deepEqual(await store.track(leading, now), { duplicate: true })
  await assert.rejects(async () => store.track({ ...leading, eventId: 'blocked' }, now), {
    code: 'item_blocked',
  })
  const retry = await store.recommend(query, now)
  assert.deepEqual((await store.status(now)).usage, { events: 7, recommendations: 1, items: 7 })
  return [result, retry]
}

await test('seven-day popularity ties and retries after a block match SQLite', async (t) => {
  const sqlite = openSqlite({ path: ':memory:', engine })
  t.after(sqlite.close)
  const { store } = await connect(t, 'popularity')
  const expected = await exercisePopularity(sqlite)
  assert.deepEqual(expected, [
    { items: ['leading', 'é', 'A', 'A ', 'seed'], strategy: 'popular', modelVersion: null },
    { items: ['é', 'A', 'A ', 'seed'], strategy: 'popular', modelVersion: null },
  ])
  assert.deepEqual(await exercisePopularity(store), expected)
})

async function retentionBoundary(store: Database) {
  const event = interaction('A', 'fast', 'viewer', now + 300_000)
  await store.seed(['A', 'B'], now)
  await store.track(event, now)
  await assert.rejects(
    async () => store.track(interaction('C', 'future', 'viewer', now + 300_001), now),
    { code: 'invalid_timestamp' },
  )
  await store.maintain(now + RETENTION - 1)
  const one = await store.recommend(query, now + RETENTION - 1)
  assert.deepEqual(one.items, ['B'])
  assert.deepEqual(await store.track(event, now + RETENTION - 1), { duplicate: true })
  await store.maintain(now + RETENTION)
  const two = await store.recommend(query, now + RETENTION)
  assert.deepEqual(two.items, ['A', 'B'])
  assert.equal((await store.status(now + RETENTION)).usage.recommendations, 1)
}

await test('the future timestamp tolerance cannot extend the exclusion window', async (t) => {
  const sqlite = openSqlite({ engine, path: ':memory:' })
  t.after(sqlite.close)
  await retentionBoundary(sqlite)
  await retentionBoundary((await connect(t, 'retention')).store)
})

async function largeCatalog(store: Database) {
  const items = Array.from({ length: 1000 }, (_, i) => '강의-' + i)
  items[0] = '🍎'.repeat(32)
  items[1] = "a'\\?b "
  await store.seed(items, now)
  const request = { ...query, limit: 50, key: undefined }
  assert.deepEqual((await store.recommend(request, now)).items, items.slice(0, 50))
  await Promise.all(
    items
      .slice(0, 105)
      .map((item, i) =>
        Promise.resolve(store.track(interaction(item, item, 'mentor', now - 200 + i), now)),
      ),
  )
  await store.track(interaction(items[1], 'own'), now)
  await store.train(now)
  const ranked = await store.recommend(request, now)
  assert.equal(ranked.items.length, 50)
  assert.equal(ranked.strategy, 'personalized')
  await store.train(now)
  assert.deepEqual((await store.recommend(request, now)).items, ranked.items)
  return ranked
}

await test('a full seed list and multi-batch publication keep exact IDs and rankings', async (t) => {
  const sqlite = openSqlite({ engine, path: ':memory:' })
  t.after(sqlite.close)
  const { store } = await connect(t, 'bulk')
  assert.deepEqual(await largeCatalog(store), await largeCatalog(sqlite))
})

await test('concurrent project initialization shares one secret', async (t) => {
  const connections = await Promise.all(
    Array.from({ length: 8 }, () => connect(t, 'initialization')),
  )
  const [first, second] = connections
  assert.ok(first && second)
  const event = interaction('shared', 'event')
  assert.deepEqual(await first.store.track(event, now), { duplicate: false })
  assert.deepEqual(await second.store.track(event, now), { duplicate: true })
})
