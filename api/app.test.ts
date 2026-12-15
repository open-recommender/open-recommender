import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { loadEngine } from '../runtime/engine.ts'
import { createApp } from './app.ts'
import { openSqlite } from './sqlite.ts'
import { DAY, RETENTION, type Limits, type Recommendation } from './store.ts'

const NOW = Date.parse('2026-12-13T00:00:00Z')
const engine = loadEngine(readFileSync(new URL('../engine/dist/engine_bg.wasm', import.meta.url)))
const apiKey = 'test.api'
const adminKey = 'test.admin'

function event(userId: string, itemId: string, eventId: string, occurredAt = NOW) {
  return { userId, itemId, eventId, occurredAt: new Date(occurredAt).toISOString() }
}

function assertRecommendation(result: { status: number; body: unknown }, expected: Recommendation) {
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, expected)
}

function setup(t: TestContext, limits: Limits = {}) {
  const store = openSqlite({ engine, path: ':memory:', limits })
  t.after(store.close)
  const clock = { now: NOW }
  const app = createApp({ store, apiKey, adminKey, now: () => clock.now })

  async function request(path: string, data?: unknown, key?: string) {
    const admin = path.startsWith('/admin/')
    const headers = new Headers({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${admin ? adminKey : apiKey}`,
    })
    if (key !== undefined) headers.set('Idempotency-Key', key)
    const methods = new Map([
      ['/admin/status', 'GET'],
      ['/admin/seed', 'PUT'],
      ['/admin/model', 'DELETE'],
    ])
    const response = await app.request(path, {
      method: methods.get(path) ?? 'POST',
      headers,
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    })
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff')
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
    const body: unknown = await response.json()
    assert.ok(
      body !== null &&
        typeof body === 'object' &&
        'requestId' in body &&
        typeof body.requestId === 'string',
    )
    const { requestId: _requestId, ...payload } = body
    return { status: response.status, body: payload }
  }

  return {
    store,
    app,
    clock,
    request,
    track: (data: unknown) => request('/v1/events', data),
    recommend: (userId: string, limit = 10, key?: string) =>
      request('/v1/recommendations', { userId, limit }, key),
  }
}

await test('identifiers are bounded by UTF-8 bytes for short and long strings', async (t) => {
  const { track } = setup(t)
  const valid = ['a'.repeat(128), '한'.repeat(42), '한'.repeat(42) + 'ab', '😀'.repeat(32)]
  const invalid = [...valid.map((item) => item + '한'), '\ud800']
  const accepted = await Promise.all(valid.map((item, i) => track(event('u', item, String(i)))))
  const rejected = await Promise.all(invalid.map((item) => track(event('u', item, 'invalid'))))
  for (const result of accepted) assert.equal(result.status, 201)
  for (const result of rejected) assert.equal(result.status, 400)
})

await test('events require occurredAt and reject old fields before recording usage', async (t) => {
  const { track, store } = setup(t)
  const fields = { eventId: 'order-1', userId: 'buyer', itemId: 'dripper' }
  const occurredAt = new Date(NOW).toISOString()
  const watchedAt = occurredAt
  const invalidTimes = [{}, { watchedAt }, { occurredAt, watchedAt }, { createdAt: occurredAt }]
  const responses = await Promise.all(invalidTimes.map((time) => track({ ...fields, ...time })))
  for (const response of responses) {
    assert.deepEqual(response, { status: 400, body: { code: 'invalid_request' } })
  }
  assert.equal(store.status(NOW).usage.events, 0)
  assert.equal((await track({ ...fields, occurredAt })).status, 201)
})

await test('release scenario: 100 retries, read-after-write, stable charging and immediate blocks', async (t) => {
  const { store, track, recommend, request } = setup(t)
  const sample = ['1A', '1B', '2A', '2C', '3B', '4B', '5A', '6B']
  const initial = await Promise.all(
    sample.map((entry, i) => track(event(entry.charAt(0), entry.charAt(1), String(i)))),
  )
  for (const result of initial) assert.equal(result.status, 201)
  store.maintain(NOW)
  assert.equal(store.status(NOW).personalized, false)
  assertRecommendation(await recommend('U', 2), {
    items: ['B', 'A'],
    strategy: 'popular',
    modelVersion: null,
  })

  const first = event('U', 'A', 'watch-A')
  const results = await Promise.all(Array.from({ length: 100 }, () => track(first)))
  assert.equal(results.filter((row) => row.status === 201).length, 1)
  assert.equal(
    results.filter(
      (row) => row.status === 200 && 'duplicate' in row.body && row.body.duplicate === true,
    ).length,
    99,
  )
  assertRecommendation(await recommend('U', 2), {
    items: ['B', 'C'],
    strategy: 'popular',
    modelVersion: null,
  })
  assert.equal((await track({ ...first, itemId: 'D' })).status, 409)
  assert.deepEqual(store.status(NOW).usage, { events: 9, recommendations: 2, items: 3 })
  assert.equal((await track(event('U', 'B', 'watch-B'))).status, 201)
  const beforeBlock = {
    items: ['C'],
    strategy: 'popular',
    modelVersion: null,
  } satisfies Recommendation
  assertRecommendation(await recommend('U', 2, 'query'), beforeBlock)
  assert.equal(store.status(NOW).usage.recommendations, 3)
  assertRecommendation(await recommend('U', 2, 'query'), beforeBlock)
  assert.equal(store.status(NOW).usage.recommendations, 3)
  assert.equal((await request('/admin/items/block', { itemId: 'C' })).status, 200)
  const afterBlock = {
    items: [],
    strategy: 'empty',
    modelVersion: null,
  } satisfies Recommendation
  assertRecommendation(await recommend('U', 2, 'query'), afterBlock)
  assert.equal((await recommend('U', 3, 'query')).status, 409)
  assert.equal((await recommend('another', 2, 'query')).status, 409)
  assert.equal(store.status(NOW).usage.recommendations, 3)
  assertRecommendation(await recommend('U', 2, 'fresh-query'), afterBlock)
  assert.equal(store.status(NOW).usage.recommendations, 4)
  assert.equal((await track(event('U', 'C', 'watch-C'))).status, 403)
  assert.equal((await track(event('2', 'C', '3'))).status, 200)
})

await test('opt-in model, immediate personalization and disabling preserve popularity and interactions', async (t) => {
  const { store, request, track, recommend } = setup(t)
  await request('/admin/seed', { items: ['D', 'B'] })
  assertRecommendation(await recommend('U'), {
    items: ['D', 'B'],
    strategy: 'seed',
    modelVersion: null,
  })
  await track(event('1', 'B', 'b', NOW - 100))
  await track(event('1', 'A', 'a', NOW - 200))
  await track(event('U', 'A', 'u'))
  store.maintain(NOW)
  assertRecommendation(await recommend('U'), {
    items: ['B', 'D'],
    strategy: 'popular',
    modelVersion: null,
  })
  assert.deepEqual((await request('/admin/train')).body, { modelVersion: 'v1' })
  assertRecommendation(await recommend('U'), {
    items: ['B'],
    strategy: 'personalized',
    modelVersion: 'v1',
  })
  const { body: status } = await request('/admin/status')
  assert.ok('personalized' in status && 'modelVersion' in status)
  assert.equal(status.personalized, true)
  assert.equal(status.modelVersion, 'v1')
  assert.equal((await request('/admin/model')).status, 200)
  store.maintain(NOW)
  assertRecommendation(await recommend('U'), {
    items: ['B', 'D'],
    strategy: 'popular',
    modelVersion: null,
  })
  assert.equal(store.status(NOW).personalized, false)
})

await test('separate admin and service credentials, no caller-supplied project', async (t) => {
  const { app, store, track } = setup(t)
  assert.throws(() => createApp({ store, apiKey, adminKey: apiKey }))
  const headers = { Authorization: 'Bearer ' + apiKey }
  const missing = await app.request('/v1/events', { method: 'POST' })
  assert.equal(missing.status, 401)
  const unknown = await app.request('/v1/unknown', { headers })
  assert.equal(unknown.status, 404)
  assert.equal(unknown.headers.has('Allow'), false)
  const damaged = Buffer.from(JSON.stringify(event('U', 'A', 'x')))
  damaged[damaged.indexOf('U')] = 255
  const rejected = await app.request('/v1/events', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: damaged,
  })
  assert.equal(rejected.status, 400)
  assert.equal(missing.headers.get('WWW-Authenticate'), 'Bearer')
  assert.equal((await app.request('/admin/status', { headers })).status, 403)
  assert.equal(
    (
      await app.request('/v1/events', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + adminKey },
      })
    ).status,
    403,
  )
  assert.equal(
    (
      await app.request('/v1/events', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: '{bad json',
      })
    ).status,
    400,
  )
  assert.equal((await track({ ...event('U', 'A', 'x'), projectId: 'Q' })).status, 400)
  assert.equal((await track(event('U', 'A', 'x'.repeat(9000)))).status, 413)
  assert.equal(store.status(NOW).usage.events, 0)
})

await test('strict ID, limit and timestamp parsing before SQLite writes', async (t) => {
  const { track, request, store } = setup(t)
  const badUsers = [null, '', 'x\0y', '\ud800', '가'.repeat(43)]
  const badDates = [
    '2026-12-01',
    '2026-12-12T12:00:00',
    '2026-11-31T12:00:00Z',
    '2026-12-13T00:05:01Z',
    new Date(NOW - RETENTION).toISOString(),
  ]
  const badLimits = [null, '10', 0, -1, 1.5, 51]
  const invalid = await Promise.all([
    ...badUsers.map((userId) => track({ ...event('U', 'A', 'x'), userId })),
    ...badDates.map((occurredAt) => track({ ...event('U', 'A', 'x'), occurredAt })),
    ...badLimits.map((limit) => request('/v1/recommendations', { userId: 'U', limit })),
  ])
  for (const result of invalid) assert.equal(result.status, 400)
  assert.equal((await request('/v1/recommendations', { userId: 'U' }, 'x,y')).status, 400)
  assert.equal((await request('/admin/seed', { items: ['A', 'A'] })).status, 400)
  assert.equal((await track(event('U', 'A', 'x', NOW + 300_000))).status, 201)
  assert.equal(
    (await track({ ...event('U', 'A', 'x'), occurredAt: '2026-12-13T09:05:00+09:00' })).status,
    200,
  )
  assert.deepEqual(store.status(NOW).usage, { events: 1, recommendations: 0, items: 1 })
})

await test('limits roll back rejected writes, retries across month boundary remain free', async (t) => {
  const { store, request, clock, track, recommend } = setup(t, {
    events: 1,
    items: 2,
    recommendations: 1,
  })
  clock.now = Date.parse('2026-12-31T23:59:00Z')
  assert.equal((await request('/admin/seed', { items: ['A', 'B', 'C'] })).status, 429)
  assert.equal(store.status(clock.now).usage.items, 0)
  const first = event('U', 'A', 'x', clock.now)
  assert.equal((await track(first)).status, 201)
  const denied = await track(event('U', 'B', 'y', clock.now))
  assert.equal(denied.status, 429)
  assert.deepEqual(denied.body, {
    code: 'quota_exceeded',
    resetAt: '2027-01-01T00:00:00.000Z',
  })
  assert.equal((await track(first)).status, 200)
  assert.equal((await recommend('U', 1, 'k')).status, 200)
  assert.equal((await recommend('U', 1)).status, 429)
  assert.equal((await recommend('U', 1, 'k')).status, 200)
  assert.deepEqual(store.status(clock.now).usage, { events: 1, recommendations: 1, items: 1 })
  clock.now += 60000
  assert.equal((await recommend('U', 1, 'k')).status, 200)
  assert.equal(store.status(clock.now).usage.recommendations, 0)
  clock.now += DAY
  assert.equal((await recommend('U', 1, 'k')).status, 200)
  assert.equal(store.status(clock.now).usage.recommendations, 1)
})

await test('a monthly reset cannot fix a blocked item or a full catalog', async (t) => {
  const { store, track } = setup(t, { events: 1, items: 2 })
  store.block('B')
  const first = event('U', 'A', 'first')
  assert.equal((await track(first)).status, 201)
  assert.deepEqual(await track(event('U', 'B', 'blocked')), {
    status: 403,
    body: { code: 'item_blocked' },
  })
  assert.deepEqual(await track(event('U', 'C', 'new')), {
    status: 429,
    body: { code: 'quota_exceeded' },
  })
  assert.deepEqual(await track(event('U', 'A', 'again')), {
    status: 429,
    body: { code: 'quota_exceeded', resetAt: '2027-01-01T00:00:00.000Z' },
  })
  assert.deepEqual(await track(first), { status: 200, body: { duplicate: true } })
  assert.deepEqual(store.status(NOW).usage, { events: 1, recommendations: 0, items: 2 })
})

await test('deletion revokes access, drops model and popularity, keeps billing', async (t) => {
  const { store, request, track, recommend } = setup(t)
  await request('/admin/seed', { items: ['safe'] })
  await track(event('U', 'A', 'a'))
  await track(event('U', 'B', 'b'))
  await recommend('U', 2, 'user-query')
  await request('/admin/train')
  assert.equal(store.status(NOW).modelVersion, 'v1')
  assert.equal((await request('/admin/users/delete', { userId: 'U' })).status, 200)
  assert.equal((await recommend('U', 2, 'user-query')).status, 403)
  assert.equal((await track(event('U', 'A', 'a'))).status, 403)
  assertRecommendation(await recommend('other'), {
    items: ['safe'],
    strategy: 'seed',
    modelVersion: null,
  })
  assert.deepEqual(store.status(NOW).usage, { events: 2, recommendations: 2, items: 3 })
})

await test('ML-1M scores the training catalogue only, with no seed completion for returning users', async (t) => {
  const { request, track, recommend } = setup(t)
  await request('/admin/seed', { items: ['D'] })
  await track(event('guide', 'A', '1', NOW - 2))
  await track(event('guide', 'C', '2', NOW - 1))
  await track(event('guide', 'B', '3'))
  await track(event('u7', 'A', '4'))
  await request('/admin/train')
  assertRecommendation(await recommend('u7'), {
    strategy: 'personalized',
    modelVersion: 'v1',
    items: ['C', 'B'],
  })
  assertRecommendation(await recommend('new'), {
    items: ['A', 'C', 'B', 'D'],
    strategy: 'popular',
    modelVersion: null,
  })
  await track(event('u7', 'C', '5'))
  await track(event('u7', 'B', '6'))
  assertRecommendation(await recommend('u7'), {
    strategy: 'empty',
    modelVersion: 'v1',
    items: [],
  })
})

await test('a transition below the first hundred beats an unlinked item with the same frequency', async (t) => {
  const { store, track, request, recommend } = setup(t)
  // All targets tie by evidence. The background-only item wins a SHA-256 tie if the last link is lost.
  const ordered = Array.from({ length: 102 }, (_, i) => ({
    digest: createHash('sha256').update(String(i)).digest('hex'),
    id: String(i),
  }))
    .toSorted((a, b) => a.digest.localeCompare(b.digest))
    .map((entry) => entry.id)
  const background = ordered[0]
  const last = ordered.at(-1)
  assert.ok(background && last)
  await track(event('single', background, 'single'))
  await track(event('u7', 'source', 'seen'))
  for (const item of ordered.slice(1)) {
    store.track({ userId: item, itemId: 'source', eventId: 'a' + item, occurredAt: NOW - 1 }, NOW)
    store.track({ userId: item, itemId: item, eventId: 'b' + item, occurredAt: NOW }, NOW)
  }
  assert.equal((await request('/admin/train')).status, 200)
  for (const itemId of ordered.slice(1, -1)) store.block(itemId)
  assertRecommendation(await recommend('u7'), {
    strategy: 'personalized',
    modelVersion: 'v1',
    items: [last, background],
  })
})
