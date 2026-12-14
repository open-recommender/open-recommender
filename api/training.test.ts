import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadEngine } from '../runtime/engine.ts'
import { openSqlite } from './sqlite.ts'
import { training } from './training.ts'

await test('background training keeps the event loop responsive and publishes a new model', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'recommender-worker-'))
  const path = join(directory, 'db.sqlite')
  const engine = loadEngine(readFileSync(new URL('../engine/dist/engine_bg.wasm', import.meta.url)))
  const store = openSqlite({ path, engine })
  const worker = training(path, undefined)
  const now = Date.now()
  try {
    store.track({ userId: 'u', eventId: '1', itemId: 'A', occurredAt: now }, now)
    store.track({ userId: 'v', eventId: '2', itemId: 'B', occurredAt: now }, now)
    const pending = worker.train(now)
    await assert.rejects(worker.train(now), { code: 'unavailable' })
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(store.status(now).modelVersion, null)
    assert.deepEqual(await pending, { modelVersion: 'v1' })
    assert.deepEqual(store.recommend({ userId: 'u', limit: 1, key: undefined }, now).items, ['B'])
    await worker.maintain(now)
  } finally {
    await worker.close()
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
