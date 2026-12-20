import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Hono } from 'hono'
import { operations } from './operations.ts'
import { ApiError } from './store.ts'

await test('slow probes share a deadline and never queue more database calls', async () => {
  const stuck = Promise.withResolvers<boolean>()
  let calls = 0
  const ops = operations(
    () => {
      calls++
      return stuck.promise
    },
    1,
    25,
  )
  const app = new Hono()
  app.use(ops.middleware)
  const replies = await Promise.all(
    Array.from({ length: 20 }, () => Promise.resolve(app.request('/readyz'))),
  )
  assert(replies.every((reply) => reply.status === 503))
  assert.equal((await app.request('/readyz')).status, 503)
  assert.equal(calls, 1)
  assert.equal((await app.request('/livez')).status, 204)
  stuck.resolve(true)
})

await test('overload rejects excess work and drain waits for admitted work', async () => {
  assert.throws(() => operations(() => true, 0))
  const ops = operations(() => true, 1)
  const started = Promise.withResolvers<undefined>()
  const finish = Promise.withResolvers<undefined>()
  const app = new Hono()
  app.use(ops.middleware)
  app.onError((error, c) => {
    assert(error instanceof ApiError)
    return c.json({ code: error.code }, error.status)
  })
  app.get('/work', async (c) => {
    started.resolve(undefined)
    await finish.promise
    return c.text('done')
  })
  const accepted = app.request('/work')
  await started.promise
  const denied = await app.request('/work')
  assert.equal(denied.status, 503)
  assert.equal(denied.headers.get('retry-after'), '1')
  assert.equal((await app.request('/readyz')).status, 204)
  const drained = ops.drain()
  assert.equal((await app.request('/readyz')).status, 503)
  assert.equal((await app.request('/livez')).status, 204)
  assert.equal(ops.snapshot().active, 1)
  finish.resolve(undefined)
  await drained
  assert.equal((await accepted).status, 200)
  assert.equal((await app.request('/work')).status, 503)
  const summary = ops.snapshot()
  assert.equal(summary.active, 0)
  assert.equal(summary.rejected, 1)
  assert.equal(summary.completed, 1)
  assert.equal(ops.snapshot().completed, 0)
})

await test('summaries distinguish handler errors from probe failures', async () => {
  const ops = operations(() => false, 2)
  const app = new Hono()
  app.use(ops.middleware)
  app.get('/fail', (c) => c.body(null, 500))
  await app.request('/missing')
  await app.request('/fail')
  await app.request('/readyz')
  const summary = ops.snapshot()
  assert.equal(summary.completed, 2)
  assert.equal(summary.clientErrors, 1)
  assert.equal(summary.serverErrors, 1)
  assert.equal(summary.unready, 1)
  assert.equal(ops.snapshot().unready, 0)
})
