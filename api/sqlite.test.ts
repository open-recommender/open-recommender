import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { loadEngine, type Engine } from '../runtime/engine.ts'
import { openSqlite } from './sqlite.ts'
import { DAY } from './store.ts'

const NOW = Date.parse('2026-12-13T00:00:00Z')
const engine = loadEngine(readFileSync(new URL('../engine/dist/engine_bg.wasm', import.meta.url)))
const query = { userId: 'U', limit: 3, key: undefined }
function watch(itemId: string, offset = 0, userId = 'U') {
  return { userId, itemId, eventId: `${itemId}-${offset}`, watchedAt: NOW - offset }
}

function database(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'open-recommender-'))
  const path = join(directory, 'data.sqlite')
  const connections: (() => void)[] = []
  t.after(() => {
    for (const close of connections) close()
    rmSync(directory, { recursive: true, force: true })
  })
  function open(projectId: string, custom: Engine = engine) {
    const store = openSqlite({ engine: custom, path, projectId })
    connections.push(store.close)
    return store
  }
  return { path, open }
}

await test('file restart preserves receipts and project-scoped identities', (t) => {
  const { path, open } = database(t)
  const first = openSqlite({ path, projectId: 'P', engine })
  first.seed(['A', 'B'])
  first.track(watch('A'), NOW)
  first.recommend({ ...query, key: 'retry' }, NOW)
  first.close()
  const p = open('P')
  const q = open('Q')
  assert.equal(p.track(watch('A'), NOW).duplicate, true)
  assert.deepEqual(p.recommend({ ...query, key: 'retry' }, NOW).items, ['B'])
  assert.equal(q.track(watch('A'), NOW).duplicate, false)
  assert.deepEqual(q.recommend({ ...query, key: 'retry' }, NOW).items, [])
  assert.deepEqual(p.status(NOW).usage, { events: 1, recommendations: 1, items: 2 })
  q.deleteUser('U', NOW)
  assert.deepEqual(p.recommend(query, NOW).items, ['B'])
})

await test('all retained watches are excluded beyond the scoring window; late receipts survive cleanup', (t) => {
  const { open } = database(t)
  const store = open('P')
  store.seed(['old'])
  const old = watch('old', 27 * DAY)
  store.track(old, NOW)
  for (let i = 0; i < 20; i++) store.track(watch(`new-${i}`, i), NOW)
  assert.deepEqual(store.recommend(query, NOW).items, [])
  store.maintain(NOW + 8 * DAY)
  assert.deepEqual(store.recommend(query, NOW + 8 * DAY).items, ['old'])
  assert.equal(store.track(old, NOW + 8 * DAY).duplicate, true)
  store.block('old')
  assert.deepEqual(store.recommend(query, NOW + 8 * DAY).items, [])
})

await test('weekly changes train only after opt-in; a corrupted model falls back to popularity', (t) => {
  const { path, open } = database(t)
  const store = open('P')
  store.track(watch('A', 2000, 'other'), NOW)
  store.track(watch('B', 1000, 'other'), NOW)
  store.train(NOW)
  store.track(watch('A'), NOW)
  store.maintain(NOW + DAY)
  assert.equal(store.status(NOW + DAY).modelVersion, 'v1')
  assert.equal(store.recommend(query, NOW + DAY).strategy, 'personalized')
  const db = new DatabaseSync(path)
  db.exec("UPDATE model SET payload='corrupted'")
  db.close()
  assert.equal(store.recommend(query, NOW + DAY).strategy, 'popular')
  store.maintain(NOW + 7 * DAY)
  assert.equal(store.status(NOW + 7 * DAY).modelVersion, 'v2')
  store.maintain(NOW + 14 * DAY)
  assert.equal(store.status(NOW + 14 * DAY).modelVersion, 'v2')
})

await test('deletion during training cannot republish a stale version', (t) => {
  const { open } = database(t)
  const writer = open('P')
  writer.track(watch('A', 100), NOW)
  writer.track(watch('B'), NOW)
  writer.train(NOW)
  const concurrent = open('P', {
    ...engine,
    train(input) {
      writer.deleteUser('U', NOW)
      return engine.train(input)
    },
  })
  assert.throws(() => concurrent.train(NOW), { code: 'unavailable' })
  assert.equal(writer.status(NOW).modelVersion, null)
  assert.equal(writer.recommend({ ...query, userId: 'another' }, NOW).strategy, 'empty')
})

await test('invalid engine output fails closed without quota or receipt side effects', (t) => {
  const { open } = database(t)
  const broken = open('P', { ...engine, rank: () => ({ items: ['blocked'], strategy: 'seed' }) })
  broken.block('blocked')
  assert.throws(() => broken.recommend({ ...query, key: 'retry' }, NOW), { code: 'unavailable' })
  assert.equal(broken.status(NOW).usage.recommendations, 0)
  const restored = open('P')
  restored.recommend({ ...query, key: 'retry', limit: 1 }, NOW)
  assert.equal(restored.status(NOW).usage.recommendations, 1)
})
