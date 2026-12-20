import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'

const apiKey = crypto.randomUUID()
const adminKey = crypto.randomUUID()

function temporaryDatabase(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'recovery-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return join(dir, 'test.sqlite')
}

async function start(t: TestContext, path: string) {
  const child = spawn(process.execPath, ['server.ts'], {
    env: { API_KEY: apiKey, ADMIN_KEY: adminKey, DB_PATH: path, PORT: '0', HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const exit = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
    await exit
  })
  const ready: unknown = (await Promise.race([once(child.stdout, 'data'), exit]))[0]
  assert(Buffer.isBuffer(ready), 'Server exited before listening')
  const port = Number(/127\.0\.0\.1:(\d+)/u.exec(ready.toString())?.[1])
  assert(port > 0)
  const base = 'http://127.0.0.1:' + port
  async function status() {
    const response = await fetch(base + '/admin/status', {
      headers: { Authorization: 'Bearer ' + adminKey },
    })
    assert.equal(response.status, 200)
    const data: unknown = await response.json()
    assert(data && typeof data === 'object' && 'usage' in data)
    return data.usage
  }
  return { child, exit, port, base, status }
}

await test(
  'recover acknowledged writes and retry interrupted requests exactly once',
  { timeout: 30000 },
  async (t) => {
    const path = temporaryDatabase(t)
    const first = await start(t, path)
    const occurredAt = new Date().toISOString()
    const requests = Array.from({ length: 128 }, (_, index) => {
      const key = String(index)
      const event = index % 2 === 0
      const body = event
        ? { eventId: key, userId: 'reader', itemId: 'article', occurredAt }
        : { userId: 'reader', limit: 1 }
      return async (base: string) => {
        const response = await fetch(base + (event ? '/v1/events' : '/v1/recommendations'), {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + apiKey,
            'Content-Type': 'application/json',
            ...(!event ? { 'Idempotency-Key': key } : {}),
          },
          body: JSON.stringify(body),
        })
        await response.arrayBuffer()
        assert(response.ok)
        return response.status
      }
    })
    const acknowledged = new Set<number>()
    const pending = requests.map(async (send, index) => {
      const status = await send(first.base)
      acknowledged.add(index)
      if (acknowledged.size === 16) first.child.kill('SIGKILL')
      return status
    })
    const outcomes = await Promise.allSettled(pending)
    assert.deepEqual(await first.exit, [null, 'SIGKILL'])
    assert(acknowledged.size >= 16 && acknowledged.size < requests.length)
    for (const result of outcomes) {
      if (result.status === 'rejected') assert(result.reason instanceof TypeError)
    }

    const recovered = await start(t, path)
    const before = await recovered.status()
    await Promise.all(
      requests.map(async (send, index) => {
        if (acknowledged.has(index)) assert.equal(await send(recovered.base), 200)
      }),
    )
    assert.deepEqual(await recovered.status(), before)
    await Promise.all(requests.map((send) => send(recovered.base)))
    assert.deepEqual(await recovered.status(), { events: 64, recommendations: 64, items: 1 })
    recovered.child.kill('SIGTERM')
    assert.deepEqual(await recovered.exit, [0, null])
    using db = new DatabaseSync(path, { readOnly: true })
    assert.equal(db.prepare('PRAGMA integrity_check').get()?.['integrity_check'], 'ok')
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined)
  },
)

await test(
  'shutdown drains the server even with an incomplete request',
  { timeout: 20000 },
  async (t) => {
    const server = await start(t, temporaryDatabase(t))
    const socket = createConnection(server.port, '127.0.0.1')
    t.after(() => {
      socket.destroy()
    })
    await once(socket, 'connect')
    socket.write(
      'POST /v1/events HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ' +
        apiKey +
        '\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{',
    )
    await server.status()
    server.child.kill('SIGTERM')
    assert.deepEqual(await server.exit, [0, null])
  },
)

await test(
  'readiness follows project availability without leaking details or charging usage',
  { timeout: 15000 },
  async (t) => {
    const path = temporaryDatabase(t)
    const { base, status } = await start(t, path)
    const before = await status()
    async function check(route: string, expected: number) {
      const response = await fetch(base + route)
      assert.equal(response.status, expected)
      assert.equal(await response.text(), '')
      assert.match(response.headers.get('cache-control') ?? '', /no-store/)
    }
    await check('/livez', 204)
    await check('/readyz', 204)
    assert.equal((await fetch(base + '/admin/status')).status, 401)
    using db = new DatabaseSync(path)
    db.exec('ALTER TABLE projects RENAME TO paused_projects')
    await new Promise((resolve) => setTimeout(resolve, 1100))
    await check('/readyz', 503)
    await check('/livez', 204)
    db.exec('ALTER TABLE paused_projects RENAME TO projects')
    await new Promise((resolve) => setTimeout(resolve, 1100))
    await check('/readyz', 204)
    assert.deepEqual(await status(), before)
  },
)
