import assert from 'node:assert/strict'
import { OpenRecommender } from '@open-recommender/sdk'
import fixture from '../benchmarks/pctm-fixture.json' with { type: 'json' }

const { API_KEY: apiKey, ADMIN_KEY: adminKey, BASE_URL: baseUrl } = process.env
assert.ok(apiKey && adminKey && baseUrl && new URL(baseUrl).hostname === '127.0.0.1')
const client = new OpenRecommender({ apiKey, baseUrl })
const headers = { authorization: 'Bearer ' + adminKey }
async function train() {
  const response = await fetch(baseUrl + '/admin/train', {
    method: 'POST',
    headers,
    redirect: 'error',
  })
  assert.ok(response.ok)
}

const retry = { idempotencyKey: 'retry' }
const viewer = '시청자'
async function checkRetries(write: boolean) {
  if (write) {
    const first = { eventId: 'original', watchedAt: new Date(Date.now() - 10000).toISOString() }
    const writes = await Promise.all(
      Array.from({ length: 100 }, () => client.track('sample', '영화-A', first)),
    )
    assert.equal(writes.filter((event) => event.duplicate).length, 99)
    await client.track('sample', '영화-B')
    await train()
    await client.track(viewer, '영화-A')
    const reads = await Promise.all(
      Array.from({ length: 100 }, () => client.recommend(viewer, retry)),
    )
    for (const items of reads) assert.deepEqual(items, ['영화-B'])
    await client.track(viewer, '영화-B')
    await client.track('fresh', '영화-A')
  }

  // Retries reflect new watches without charging twice, even after a restore.
  assert.deepEqual(await client.recommend(viewer, retry), [])
  assert.deepEqual(await client.recommend('fresh', { idempotencyKey: 'fresh' }), ['영화-B'])
  const read = await fetch(baseUrl + '/admin/status', { headers, redirect: 'error' })
  assert.equal(read.status, 200)
  assert.partialDeepStrictEqual(await read.json(), {
    usage: { events: 5, recommendations: 2, items: 2 },
  })
}

async function checkRanking(write: boolean) {
  if (write) {
    const start = Date.now() - 10_000
    await Promise.all(
      fixture.histories.flatMap((watches, user) =>
        watches.map((item, position) =>
          client.track(String(user), item, {
            watchedAt: new Date(start + position).toISOString(),
          }),
        ),
      ),
    )
    await train()
  }
  assert.deepEqual(await client.recommend('0'), fixture.expected.ml1m)
}

const write = process.argv[2] === 'write'
if (process.argv[3] === 'pctm') await checkRanking(write)
else await checkRetries(write)
process.stdout.write(`Passed Docker SDK test (${process.argv.slice(2).join(' ')})\n`)
