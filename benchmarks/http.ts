import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Agent, IncomingMessage, request } from 'node:http'
import { json } from 'node:stream/consumers'
import { OpenRecommender } from '../sdk/index.ts'
import { listen } from '../api/listen.ts'
import { createApp } from '../api/app.ts'
import { openSqlite, openHttpSqlite } from '../api/sqlite.ts'
import { loadEngine } from '../runtime/engine.ts'

const script = fileURLToPath(import.meta.url)
const wasm = readFileSync('engine/dist/engine_bg.wasm')
const engine = loadEngine(wasm)
const apiKey = 'loopback-benchmark'
const users = 1000
const concurrency = Number(process.env['BENCH_CONCURRENCY'] ?? 4)
const connections = process.env['BENCH_CONNECTIONS'] ?? 'auto'
if (!['auto', 'fresh', 'reuse'].includes(connections)) throw new Error('Invalid BENCH_CONNECTIONS')
const client = process.env['BENCH_CLIENT']
if (client !== undefined && (connections !== 'auto' || !['sdk', 'fetch'].includes(client)))
  throw new Error('BENCH_CLIENT requires sdk or fetch with automatic connections')
const warmup = connections === 'reuse' ? concurrency : 100
const count = Number(process.env['BENCH_REQUESTS'] ?? 1000)
if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 1000)
  throw new Error('Invalid BENCH_CONCURRENCY')
if (!Number.isSafeInteger(count) || count < concurrency || count > 1000000)
  throw new Error('Invalid BENCH_REQUESTS')

function seed(path: string) {
  const store = openSqlite({ path, engine })
  const now = Date.now()
  try {
    for (let i = 0; i < users; i++) {
      for (let j = 0; j < 20; j++) {
        store.track(
          {
            userId: String(i),
            itemId: String((i * 10 + j) % 10000),
            eventId: `${i}-${j}`,
            occurredAt: now - 20 + j,
          },
          now,
        )
      }
    }
    assert.equal(store.train(now).modelVersion, 'v1')
  } finally {
    store.close()
  }
}

async function measure(port: string) {
  const baseUrl = `http://127.0.0.1:${port}`
  const sdk = new OpenRecommender({ baseUrl, apiKey })
  const url = `${baseUrl}/v1/recommendations`
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }
  const agents = Array.from(
    { length: connections === 'reuse' ? concurrency : 0 },
    () => new Agent({ keepAlive: true, maxSockets: 1 }),
  )
  let reused = 0
  async function post(index: number, warming: boolean) {
    const userId = String((index * 37) % users)
    if (client === 'sdk') return sdk.recommend(userId)
    const body = JSON.stringify({ userId, limit: 10 })
    if (connections === 'auto') {
      const options =
        client === 'fetch'
          ? {
              headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
              redirect: 'error' as const,
              signal: AbortSignal.timeout(5000),
            }
          : { headers }
      const response = await fetch(url, { method: 'POST', ...options, body })
      assert.equal(response.status, 200)
      return response.json() as Promise<unknown>
    }
    const req = request(url, {
      method: 'POST',
      headers,
      agent: agents[index % concurrency] ?? false,
      signal: AbortSignal.timeout(30000),
    })
    req.end(body)
    const response: unknown = (await once(req, 'response'))[0]
    assert(response instanceof IncomingMessage)
    if (!warming && req.reusedSocket) reused++
    assert.equal(response.statusCode, 200)
    return json(response)
  }
  const results: string[] = []
  const samples: number[] = []
  const errors: Record<string, number> = {}
  async function send(index: number, warming = false) {
    const start = performance.now()
    const response: unknown = await post(index, warming)
    const elapsed = performance.now() - start
    let items = response
    if (client !== 'sdk') {
      assert(
        response &&
          typeof response === 'object' &&
          'strategy' in response &&
          response.strategy === 'personalized' &&
          'items' in response,
      )
      items = response.items
    }
    assert(Array.isArray(items) && items.length === 10 && new Set(items).size === 10)
    results[index] = JSON.stringify(items)
    samples.push(elapsed)
  }
  // oxlint-disable-next-line no-await-in-loop -- Keep warmup requests sequential.
  for (let i = 0; i < warmup; i++) await send(i, true)
  samples.length = 0
  results.length = 0
  const start = performance.now()
  await Promise.all(
    Array.from({ length: concurrency }, async (_, lane) => {
      for (let i = lane; i < count; i += concurrency) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- Each lane has one outstanding request.
          await send(i)
        } catch (error) {
          const cause = error instanceof TypeError ? error.cause : error
          if (
            !(cause instanceof Error) ||
            !('code' in cause) ||
            cause instanceof assert.AssertionError
          )
            throw error
          const key = cause.message.replace(/127\.0\.0\.1:\d+/u, '127.0.0.1')
          errors[key] = (errors[key] ?? 0) + 1
        }
      }
    }),
  )
  const elapsed = performance.now() - start
  for (const agent of agents) agent.destroy()
  if (client) assert.equal(samples.length, count)
  samples.sort((a, b) => a - b)
  process.stdout.write(
    JSON.stringify({
      connections,
      reused: connections === 'auto' ? undefined : reused,
      samples: samples.length,
      errors,
      p50Ms: samples[Math.ceil(samples.length * 0.5) - 1],
      p95Ms: samples[Math.ceil(samples.length * 0.95) - 1],
      p99Ms: samples[Math.ceil(samples.length * 0.99) - 1],
      requestsPerSecond: (samples.length * 1000) / elapsed,
      orderedResultsSha256:
        samples.length === count
          ? createHash('sha256').update(JSON.stringify(results)).digest('hex')
          : null,
    }),
  )
}

async function run(path: string) {
  const store = openHttpSqlite({ path, engine })
  const app = createApp({ apiKey, store })
  const memory: number[] = []
  const timer = setInterval(() => {
    memory.push(process.memoryUsage.rss())
  }, 1000)
  const server = listen(app, '127.0.0.1', 0)
  try {
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address === 'object')
    const { stdout } = await promisify(execFile)(process.execPath, [
      script,
      'client',
      String(address.port),
    ])
    const result: unknown = JSON.parse(stdout)
    if (connections !== 'auto') {
      assert(result && typeof result === 'object' && 'samples' in result && 'reused' in result)
      if (result.samples !== count || result.reused !== (connections === 'reuse' ? count : 0))
        process.exitCode = 1
    }
    process.stdout.write(
      JSON.stringify(
        {
          client,
          cpu: cpus()[0]?.model,
          os: process.platform,
          arch: process.arch,
          node: process.version,
          wasmSha256: createHash('sha256').update(wasm).digest('hex'),
          users,
          concurrency,
          warmup,
          requests: count,
          serverPeakRssKiB: process.resourceUsage().maxRSS,
          result,
          memory,
        },
        null,
        2,
      ),
    )
  } finally {
    clearInterval(timer)
    server.close()
    store.close()
  }
}

const [mode, arg] = process.argv.slice(2)
if (mode === 'client' && arg) await measure(arg)
else if (mode === 'seed' && arg) seed(arg)
else {
  const dir = mkdtempSync(join(tmpdir(), 'reco-http-'))
  try {
    const path = join(dir, 'benchmark.sqlite')
    execFileSync(process.execPath, [script, 'seed', path])
    await run(path)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
