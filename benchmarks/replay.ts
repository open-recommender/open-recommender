import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { createApp } from '../api/app.ts'
import { openSqlite } from '../api/sqlite.ts'
import { DAY } from '../api/store.ts'
import { loadEngine } from '../runtime/engine.ts'

const hour = DAY / 24
const start = Number(process.argv[2])
const fit = Number(process.argv[3])
assert.ok(Number.isSafeInteger(start) && (start === fit || start - fit === 6 * DAY))
const engine = loadEngine(readFileSync('engine/dist/engine_bg.wasm'))
const store = openSqlite({ engine, path: ':memory:' })
let now = 0
const app = createApp({ store, apiKey: 'replay', now: () => now })

async function post(path: string, body: object, status: number) {
  const response = await app.request(path, {
    method: 'POST',
    headers: { authorization: 'Bearer replay', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  assert.equal(response.status, status)
  return response.text()
}

let trained = false
let lastHour = -1
let count = 0
try {
  // The input is chronological. Never make a watch visible to its own prediction.
  for await (const line of createInterface({ input: process.stdin })) {
    const [time, userId, itemId] = line.split(',')
    const occurredAt = Number(time)
    assert.ok(userId && itemId && occurredAt >= now && occurredAt < start + DAY)
    now = occurredAt
    const eventId = String(++count)
    if (!trained && now >= fit) {
      assert.equal(store.train(fit - 1).modelVersion, 'v1')
      trained = true
    }
    if (now < start) {
      assert.equal(store.track({ eventId, userId, itemId, occurredAt }, now).duplicate, false)
      continue
    }
    const tick = Math.floor(now / hour) * hour
    if (lastHour !== tick) {
      store.maintain(tick - 1)
      lastHour = tick
    }
    const ranking = await post('/v1/recommendations', { userId, limit: 10 }, 200)
    process.stdout.write(ranking + '\n')
    await post(
      '/v1/events',
      { eventId, userId, itemId, occurredAt: new Date(now).toISOString() },
      201,
    )
  }
  const end = start + DAY - 1
  assert.equal(store.status(end).modelVersion, 'v1')
  store.maintain(end)
  assert.equal(store.status(end).modelVersion, start === fit ? 'v1' : 'v2')
} finally {
  store.close()
}
