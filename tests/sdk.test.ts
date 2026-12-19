import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OpenRecommender, RecommendationError } from '../sdk/index.ts'

const baseUrl = 'http://127.0.0.1:8787'
const apiKey = crypto.randomUUID()
await test('server secrets require a trusted transport', () => {
  assert.throws(() => new OpenRecommender({ apiKey, baseUrl: 'http://example.com' }))
  assert.throws(() => new OpenRecommender({ apiKey: ' ', baseUrl }))
})

await test('tracking preserves event identity across an uncertain write', async () => {
  const bodies: string[] = []
  const client = new OpenRecommender({
    baseUrl,
    apiKey,
    fetch: async (input, init) => {
      assert.equal(input, baseUrl + '/v1/events')
      const request = new Request(input, init)
      assert.equal(request.headers.get('authorization'), 'Bearer ' + apiKey)
      bodies.push(await request.text())
      if (bodies.length === 1) throw new TypeError('connection lost')
      return Response.json({ duplicate: true })
    },
  })
  const result = await client.track('user', 'item')
  assert.ok(result.duplicate)
  assert.equal(bodies.length, 2)
  assert.equal(bodies[0], bodies[1])
  const body: unknown = JSON.parse(bodies[0] ?? '')
  assert.ok(body && typeof body === 'object' && 'occurredAt' in body)
  assert.equal(typeof body.occurredAt, 'string')
  const occurredAt = String(body.occurredAt)
  assert.equal(new Date(occurredAt).toISOString(), occurredAt)
  assert.deepEqual(body, { eventId: result.eventId, occurredAt, userId: 'user', itemId: 'item' })
})

await test('tracking rejects unknown options instead of silently using the current time', async () => {
  const occurredAt = '2026-12-12T00:00:00.000Z'
  const bodies: unknown[] = []
  const client = new OpenRecommender({
    baseUrl,
    apiKey,
    fetch: async (input, init) => {
      bodies.push(await new Request(input, init).json())
      return Response.json({ duplicate: false })
    },
  })
  await client.track('user', 'item', { eventId: 'current', occurredAt })
  const legacy = { eventId: 'legacy', watchedAt: occurredAt }
  await assert.rejects(client.track('user', 'item', legacy), TypeError)
  await assert.rejects(client.track('user', 'item', { ...legacy, occurredAt }), TypeError)
  assert.deepEqual(bodies, [{ eventId: 'current', occurredAt, userId: 'user', itemId: 'item' }])
})

await test('recommendation retries carry one idempotency key', async () => {
  const keys: string[] = []
  const client = new OpenRecommender({
    baseUrl,
    apiKey,
    fetch: (input, init) => {
      const request = new Request(input, init)
      const key = request.headers.get('idempotency-key')
      assert.ok(key)
      keys.push(key)
      return Promise.resolve(
        keys.length === 1
          ? Response.json({ code: 'unavailable' }, { status: 503 })
          : Response.json({ items: ['film'] }),
      )
    },
  })
  assert.deepEqual(await client.recommend('u1', { limit: 1 }), ['film'])
  assert.equal(keys.length, 2)
  assert.equal(keys[0], keys[1])
})

await test('quota errors retain request metadata without retry', async () => {
  let calls = 0
  const client = new OpenRecommender({
    baseUrl,
    apiKey,
    fetch: () => {
      calls++
      return Promise.resolve(
        Response.json(
          { code: 'quota_exceeded', requestId: 'one', resetAt: '2027-01-01T00:00:00Z' },
          { status: 429 },
        ),
      )
    },
  })
  await assert.rejects(
    client.recommend('u1'),
    (e: unknown) =>
      e instanceof RecommendationError &&
      e.requestId === 'one' &&
      e.status === 429 &&
      Boolean(e.resetAt),
  )
  assert.equal(calls, 1)
})

await test('recommendation options fail before any network request', async () => {
  let requests = 0
  const client = new OpenRecommender({
    baseUrl,
    apiKey,
    fetch: () => {
      requests++
      return Promise.resolve(Response.json({ items: [] }))
    },
  })
  const options = { limit: 1, idempotency: 'request' }
  await assert.rejects(client.recommend('u', options), /idempotency.*idempotencyKey/)
  await Promise.all(
    [0, 1.5, 51].map((limit) => assert.rejects(client.recommend('u', { limit }), RangeError)),
  )
  assert.equal(requests, 0)
})
