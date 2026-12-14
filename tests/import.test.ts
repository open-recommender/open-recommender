import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { createApp } from '../api/app.ts'
import { openSqlite } from '../api/sqlite.ts'
import { loadEngine } from '../runtime/engine.ts'

const script = fileURLToPath(new URL('../scripts/import.ts', import.meta.url))
const engine = loadEngine(readFileSync(new URL('../engine/dist/engine_bg.wasm', import.meta.url)))
const occurredAt = new Date(Date.now() - 5000).toISOString()
function row(eventId: string, itemId = eventId, time = occurredAt) {
  return JSON.stringify({ eventId, itemId, occurredAt: time, userId: 'private-viewer' })
}
const a = row('a')
const b = row('b')

async function setup(t: TestContext, source: 'file' | 'stdin' = 'file', loseResponses = false) {
  const folder = mkdtempSync(join(tmpdir(), 'import-'))
  const file = join(folder, 'history.jsonl')
  const store = openSqlite({ path: ':memory:', engine })
  const apiKey = crypto.randomUUID()
  const adminKey = crypto.randomUUID()
  const app = createApp({ store, apiKey, adminKey })
  const calls: string[] = []
  const events: unknown[] = []
  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      const path = new URL(request.url).pathname
      calls.push(path)
      if (path === '/v1/events') events.push(await request.clone().json())
      const response = await app.fetch(request)
      if (source === 'file' && loseResponses && calls.length === 1)
        writeFileSync(file, row('changed'))
      if (loseResponses && [2, 3].includes(calls.length)) return new Response(null, { status: 503 })
      return response
    },
  })
  t.after(() => {
    server.close()
    store.close()
    rmSync(folder, { recursive: true, force: true })
  })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const baseUrl = `http://127.0.0.1:${address.port}`

  function run(lines: string[] | Buffer, args: string[] = [], extra: Record<string, string> = {}) {
    const input = Buffer.isBuffer(lines) ? lines : Buffer.from(lines.join('\r\n') + '\r\n')
    if (source === 'file') writeFileSync(file, input)
    const env = { API_KEY: apiKey, BASE_URL: baseUrl, ...extra }
    return new Promise<{ failed: boolean; stdout: string; stderr: string }>((resolve) => {
      const child = execFile(
        process.execPath,
        [script, source === 'stdin' ? '-' : file, ...args],
        { env },
        (error, stdout, stderr) => {
          resolve({ failed: Boolean(error), stdout, stderr })
        },
      )
      if (source === 'stdin') child.stdin?.end(input)
    })
  }
  return { run, calls, events, store, adminKey }
}

await test('invalid input, conflicts across the resume line and missing training keys send nothing', async (t) => {
  const { run, calls, adminKey } = await setup(t)
  const train = { TRAIN: '1', ADMIN_KEY: adminKey }
  const results = [
    await run([a, 'private-invalid'], [], train),
    await run(['private-invalid', b], ['2']),
    await run([a, b, row('a', 'private-other')], ['2']),
    await run([a, row('b', 'b', '2001-01-01T00:00:00Z')]),
    await run([a], ['0']),
    await run([a], ['2']),
    await run([a], [], { TRAIN: '1' }),
    await run([a], [], { TRAIN: '1', ADMIN_KEY: 'private-invalid\nkey' }),
  ]
  for (const result of results) {
    assert.ok(result.failed)
    assert.doesNotMatch(result.stderr + result.stdout, /private-/u)
  }
  assert.deepEqual(calls, [])
})

await test('import accepts either timestamp field and sends only occurredAt', async (t) => {
  const { run, events } = await setup(t)
  const legacy = a.replace('"occurredAt"', '"watchedAt"')
  const result = await run([legacy, a, b])
  assert.equal(result.failed, false, result.stderr)
  assert.match(result.stdout, /2 new events, 1 duplicates/u)
  assert.deepEqual(events, [JSON.parse(a), JSON.parse(b)])
})

await test('a missing or ambiguous timestamp aborts import before upload', async (t) => {
  const { run, calls } = await setup(t)
  const results = [
    await run([a, b.replace(/,"occurredAt":"[^"]*"/u, '')]),
    await run([a, b.slice(0, -1) + `,"watchedAt":"${occurredAt}"}`]),
    await run([a, b.slice(0, -1) + ',"watchedAt":null}']),
  ]
  for (const result of results) {
    assert.ok(result.failed)
    assert.match(result.stderr, /line 2/u)
    assert.doesNotMatch(result.stderr + result.stdout, /private-/u)
  }
  assert.deepEqual(calls, [])
})

await test('malformed stdin after valid rows sends nothing', async (t) => {
  const { run, calls, store, adminKey } = await setup(t, 'stdin')
  const result = await run([a, b, 'private-invalid'], [], { TRAIN: '1', ADMIN_KEY: adminKey })
  assert.ok(result.failed)
  assert.match(result.stderr, /line 3/u)
  assert.doesNotMatch(result.stderr + result.stdout, /private-/u)
  assert.deepEqual(calls, [])
  assert.equal(store.status(Date.now()).usage.events, 0)
})

await test('training checks access first and exact duplicates are counted once', async (t) => {
  const { run, calls, store, adminKey } = await setup(t)
  assert.ok((await run([a], [], { TRAIN: '1', ADMIN_KEY: 'wrong' })).failed)
  assert.deepEqual(calls, ['/admin/status'])
  const result = await run([a, b, b], ['2'], { TRAIN: '1', ADMIN_KEY: adminKey })
  assert.equal(result.failed, false, result.stderr)
  assert.match(result.stdout, /1 new events, 1 duplicates/u)
  assert.deepEqual(calls.slice(1), ['/admin/status', '/v1/events', '/admin/train'])
  assert.equal(store.status(Date.now()).usage.events, 1)
})

for (const source of ['file', 'stdin'] as const) {
  void test(`uncertain writes from ${source} retry the validated snapshot and require the matching checksum`, async (t) => {
    const { run, calls, store } = await setup(t, source, true)
    const lines = [a, b, row('c', '카탈로그')]
    const digest = createHash('sha256')
      .update(lines.join('\r\n') + '\r\n')
      .digest('hex')
    const first = await run(lines)
    assert.ok(first.failed)
    assert.match(first.stderr, /Resume at line 2/u)
    assert.ok(first.stderr.includes(digest))
    assert.equal(store.status(Date.now()).usage.events, 2)
    const resume = ['2', digest]
    const mismatch = await run([row('changed'), b, row('c', '카탈로그')], resume)
    assert.ok(mismatch.failed)
    assert.match(mismatch.stderr, /checksum mismatch/u)
    assert.equal(calls.length, 3)
    const retried = await run(lines, resume)
    assert.equal(retried.failed, false, retried.stderr)
    assert.match(retried.stdout, /1 new events, 1 duplicates/u)
    assert.equal(calls.length, 5)
    assert.equal(store.status(Date.now()).usage.events, 3)
  })

  void test(`invalid UTF-8 in a viewer ID from ${source} must fail before upload`, async (t) => {
    const { run, calls } = await setup(t, source)
    const input = Buffer.from(a + '\n' + b + '\n')
    input[input.lastIndexOf('private-viewer')] = 0xff
    const result = await run(input)
    assert.ok(result.failed)
    assert.match(result.stderr, /UTF-8/u)
    assert.doesNotMatch(result.stderr + result.stdout, /private-/u)
    assert.deepEqual(calls, [])
    const valid = await run([row('c', '영상�')])
    assert.equal(valid.failed, false, valid.stderr)
  })
}

await test('a split UTF-8 character is valid but a truncated final sequence is not', async (t) => {
  const { run, calls } = await setup(t)
  const event = row('c', '한')
  const padding = ' '.repeat(65535 - event.indexOf('한'))
  const input = Buffer.from(padding + event + '\n')
  const truncated = await run(Buffer.concat([input, Buffer.from([0xe1])]))
  assert.ok(truncated.failed)
  assert.match(truncated.stderr, /UTF-8/u)
  assert.deepEqual(calls, [])
  const result = await run(input)
  assert.equal(result.failed, false, result.stderr)
  assert.equal(calls.length, 1)
})
