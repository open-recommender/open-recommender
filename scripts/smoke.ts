import assert from 'node:assert/strict'
import { OpenRecommender } from '@open-recommender/sdk'
import fixture from '../benchmarks/pctm-fixture.json' with { type: 'json' }

const { API_KEY: apiKey, ADMIN_KEY: adminKey, BASE_URL: baseUrl } = process.env
assert.ok(apiKey && adminKey && baseUrl && new URL(baseUrl).hostname === '127.0.0.1')
const client = new OpenRecommender({ apiKey, baseUrl })
const headers = { authorization: 'Bearer ' + adminKey }
async function admin(path: string, body?: Record<string, string>) {
  const response = await fetch(baseUrl + '/admin/' + path, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
  })
  assert.equal(response.status, 200)
}

const retry = { idempotencyKey: 'retry' }
const fresh = { idempotencyKey: 'fresh' }
const viewer = '시청자'
const deleted = { code: 'user_deleted', status: 403 }
const blocked = { code: 'item_blocked', status: 403 }

const savedUsage = { events: 6, recommendations: 2, items: 3 }
async function checkStatus(modelVersion: string | null, usage = savedUsage) {
  const read = await fetch(baseUrl + '/admin/status', { headers, redirect: 'error' })
  assert.equal(read.status, 200)
  const status: unknown = await read.json()
  assert.partialDeepStrictEqual(status, { modelVersion, personalized: true, usage })
  assert.ok(status && typeof status === 'object' && 'trainedAt' in status)
  if (modelVersion === null) assert.equal(status.trainedAt, null)
  else assert.equal(typeof status.trainedAt, 'string')
  return status.trainedAt
}

// Apply the same post-backup changes to the live DB and the isolated restore.
async function replayChanges(occurredAt: string) {
  await admin('items/block', { itemId: '영화-B' })
  assert.deepEqual(await client.recommend('fresh', fresh), [])
  await assert.rejects(client.track('fresh', '영화-B'), blocked)
  await checkStatus('v1')
  await admin('users/delete', { userId: 'sample' })
  await checkStatus(null)
  await assert.rejects(client.recommend('sample'), deleted)
  await assert.rejects(client.track('sample', '영화-A', { eventId: 'original' }), deleted)

  // Replay late arrivals with stable IDs and timestamps on both copies.
  const next = { eventId: 'later-2', occurredAt }
  await client.track('guide', '영화-A', { eventId: 'later-1', occurredAt })
  assert.equal((await client.track('guide', '영화-C', next)).duplicate, false)
  assert.equal((await client.track('guide', '영화-C', next)).duplicate, true)
  await admin('train')
  assert.deepEqual(await client.recommend('fresh', fresh), ['영화-C'])
  await assert.rejects(client.recommend('sample'), deleted)
  await checkStatus('v2', { events: 8, recommendations: 2, items: 4 })
}

async function checkRetries(write: boolean) {
  if (write) {
    await client.track('removed', '영화-A')
    await admin('users/delete', { userId: 'removed' })
    await admin('items/block', { itemId: '보류' })
    const first = { eventId: 'original', occurredAt: new Date(Date.now() - 10000).toISOString() }
    const writes = await Promise.all(
      Array.from({ length: 100 }, () => client.track('sample', '영화-A', first)),
    )
    assert.equal(writes.filter((event) => event.duplicate).length, 99)
    await client.track('sample', '영화-B')
    await admin('train')
    await client.track(viewer, '영화-A')
    const reads = await Promise.all(
      Array.from({ length: 100 }, () => client.recommend(viewer, retry)),
    )
    for (const items of reads) assert.deepEqual(items, ['영화-B'])
    await client.track(viewer, '영화-B')
    const occurredAt = await checkStatus('v1', { events: 5, recommendations: 1, items: 3 })
    assert.ok(typeof occurredAt === 'string')
    await client.track('fresh', '영화-A', { eventId: 'saved', occurredAt })
    assert.deepEqual(await client.recommend('fresh', fresh), ['영화-B'])
  }

  // Retries reflect new watches without charging twice, even after a restore.
  const trainedAt = await checkStatus('v1')
  assert.ok(typeof trainedAt === 'string')
  const saved = await client.track('fresh', '영화-A', { eventId: 'saved', occurredAt: trainedAt })
  assert.equal(saved.duplicate, true)
  assert.deepEqual(await client.recommend(viewer, retry), [])
  assert.deepEqual(await client.recommend('fresh', fresh), ['영화-B'])
  await assert.rejects(client.track('fresh', '보류'), blocked)
  await assert.rejects(client.recommend('removed'), deleted)
  await assert.rejects(client.track('sample', '영화-B', { eventId: 'original' }), {
    code: 'idempotency_conflict',
    status: 409,
  })
  await checkStatus('v1')
  if (!write) await replayChanges(trainedAt)
}

async function checkRanking(write: boolean) {
  if (write) {
    const start = Date.now() - 10_000
    await Promise.all(
      fixture.histories.flatMap((watches, user) =>
        watches.map((item, position) =>
          client.track(String(user), item, {
            occurredAt: new Date(start + position).toISOString(),
          }),
        ),
      ),
    )
    await admin('train')
  }
  assert.deepEqual(await client.recommend('0'), fixture.expected.ml1m)
}

const [action, scenario] = process.argv.slice(2)
assert.ok(action === 'write' || action === 'restart' || action === 'restore')
assert.ok(scenario === 'pctm' || scenario === 'retries')
if (scenario === 'pctm') await checkRanking(action === 'write')
else await checkRetries(action === 'write')
process.stdout.write(`Passed Docker SDK test (${process.argv.slice(2).join(' ')})\n`)
