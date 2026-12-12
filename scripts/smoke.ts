import assert from 'node:assert/strict'
import { OpenRecommender } from '../sdk/index.ts'

const { API_KEY: apiKey, ADMIN_KEY: adminKey, BASE_URL: baseUrl } = process.env
assert.ok(apiKey && adminKey && baseUrl && new URL(baseUrl).hostname === '127.0.0.1')
const client = new OpenRecommender({ apiKey, baseUrl })
if (process.argv[2] === 'write') {
  const now = Date.now()
  const first = { eventId: 'original', watchedAt: new Date(now - 10000).toISOString() }
  assert.equal((await client.track('sample', 'a', first)).duplicate, false)
  assert.equal((await client.track('sample', 'a', first)).duplicate, true)
  await client.track('sample', 'b')
  const response = await fetch(baseUrl + '/admin/train', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + adminKey },
    redirect: 'error',
  })
  assert.ok(response.ok)
  await client.track('viewer', 'a')
  assert.deepEqual(await client.recommend('viewer'), ['b'])
  await client.track('viewer', 'b')
}
assert.deepEqual(await client.recommend('viewer'), [])
const read = await fetch(baseUrl + '/admin/status', {
  headers: { authorization: 'Bearer ' + adminKey },
  redirect: 'error',
})
assert.equal(read.status, 200)
assert.match(await read.text(), /"events":4/u)
process.stdout.write('Passed Docker SDK smoke test\n')
