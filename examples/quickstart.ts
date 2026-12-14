// Run with bash scripts/quickstart.sh. This demo owns its entire in-memory database.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createApp } from '../api/app.ts'
import { listen } from '../api/listen.ts'
import { openHttpSqlite } from '../api/sqlite.ts'
import { loadEngine } from '../runtime/engine.ts'
import { OpenRecommender } from '../sdk/index.ts'

const engine = loadEngine(readFileSync('engine/dist/engine_bg.wasm'))
const store = openHttpSqlite({ path: ':memory:', engine })
const apiKey = crypto.randomUUID()
const adminKey = crypto.randomUUID()
const server = listen(createApp({ store, apiKey, adminKey }), '127.0.0.1', 0)
try {
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address === 'object')
  const baseUrl = `http://127.0.0.1:${address.port}`
  const client = new OpenRecommender({ baseUrl, apiKey })
  const headers = { Authorization: `Bearer ${adminKey}`, 'Content-Type': 'application/json' }
  const seed = await fetch(baseUrl + '/admin/seed', {
    method: 'PUT',
    headers,
    body: JSON.stringify({ items: ['film-A', 'film-B', 'film-C'] }),
  })
  assert.equal(seed.status, 200)
  const occurredAt = new Date().toISOString()
  await client.track('u7', 'film-A', { eventId: 'e1', occurredAt })
  await client.track('u9', 'film-A', { eventId: 'e2', occurredAt })
  await client.track('u9', 'film-C', { eventId: 'e3', occurredAt })
  await client.track('u9', 'film-B', { eventId: 'e4', occurredAt })

  const before = await client.recommend('u7', { limit: 2 })
  assert.deepEqual(before, ['film-B', 'film-C'])
  process.stdout.write(`Before training: ${before.join(' -> ')}\n`)
  const train = await fetch(baseUrl + '/admin/train', { method: 'POST', headers })
  assert.equal(train.status, 200)
  const after = await client.recommend('u7', { limit: 2 })
  assert.deepEqual(after, ['film-C', 'film-B'])
  process.stdout.write(`After training:  ${after.join(' -> ')}\n`)
} finally {
  server.close()
  store.close()
}
