import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { serve } from '@hono/node-server'
import { createApp } from '../api/app.ts'
import { openSqlite } from '../api/sqlite.ts'
import { loadEngine } from '../runtime/engine.ts'

const script = fileURLToPath(import.meta.url)
const wasm = readFileSync('engine/dist/engine_bg.wasm')
const engine = loadEngine(wasm)
const apiKey = 'loopback-benchmark'
const users = 1000
const concurrency = 4
const warmup = 100
const count = 1000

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
  const results: string[] = []
  const samples: number[] = []
  async function send(index: number) {
    const start = performance.now()
    const response = await fetch(`http://127.0.0.1:${port}/v1/recommendations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: String((index * 37) % users), limit: 10 }),
    })
    const data: unknown = await response.json()
    const elapsed = performance.now() - start
    assert.equal(response.status, 200)
    assert(
      data && typeof data === 'object' && 'strategy' in data && data.strategy === 'personalized',
    )
    assert(
      'items' in data &&
        Array.isArray(data.items) &&
        data.items.length === 10 &&
        new Set(data.items).size === 10,
    )
    results[index] = JSON.stringify(data.items)
    samples.push(elapsed)
  }
  // oxlint-disable-next-line no-await-in-loop -- Keep warmup requests sequential.
  for (let i = 0; i < warmup; i++) await send(i)
  samples.length = 0
  const start = performance.now()
  await Promise.all(
    Array.from({ length: concurrency }, async (_, lane) => {
      // oxlint-disable-next-line no-await-in-loop -- Each lane has exactly one outstanding request.
      for (let i = lane; i < count; i += concurrency) await send(i)
    }),
  )
  const elapsed = performance.now() - start
  samples.sort((a, b) => a - b)
  process.stdout.write(
    JSON.stringify({
      samples: samples.length,
      p50Ms: samples[499],
      p95Ms: samples[949],
      p99Ms: samples[989],
      requestsPerSecond: (count * 1000) / elapsed,
      orderedResultsSha256: createHash('sha256').update(JSON.stringify(results)).digest('hex'),
    }),
  )
}

async function run(path: string) {
  const store = openSqlite({ path, engine })
  const app = createApp({ apiKey, store })
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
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
    process.stdout.write(
      JSON.stringify(
        {
          cpu: cpus()[0]?.model,
          os: process.platform,
          arch: process.arch,
          node: process.version,
          wasmSha256: createHash('sha256').update(wasm).digest('hex'),
          users,
          concurrency,
          warmup,
          serverPeakRssKiB: process.resourceUsage().maxRSS,
          result,
        },
        null,
        2,
      ),
    )
  } finally {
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
