import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { Agent, IncomingMessage, request } from 'node:http'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { json } from 'node:stream/consumers'

const [fixturePath, command, ...args] = process.argv.slice(2)
assert(fixturePath && command, 'Provide a fixture path and app command')
type Item = { id: string; score: number }
type Fixture = { history: string[]; excluded: string[]; limit: number; expected: Item[] }
function list(value: unknown): unknown[] {
  assert(Array.isArray(value))
  return value
}
function strings(value: unknown): string[] {
  return list(value).map((item) => {
    assert(typeof item === 'string')
    return item
  })
}
function items(value: unknown): Item[] {
  return list(value).map((item) => {
    assert(item && typeof item === 'object' && 'id' in item && 'score' in item)
    assert(typeof item.id === 'string' && typeof item.score === 'number')
    return { id: item.id, score: Math.fround(item.score) }
  })
}
const raw: unknown = JSON.parse(readFileSync(join(fixturePath, 'cases.json'), 'utf8'))
const fixtures: Fixture[] = list(raw).map((row) => {
  assert(
    row &&
      typeof row === 'object' &&
      'history' in row &&
      'excluded' in row &&
      'limit' in row &&
      'expected' in row,
  )
  assert(typeof row.limit === 'number')
  return {
    history: strings(row.history),
    excluded: strings(row.excluded),
    limit: row.limit,
    expected: items(row.expected),
  }
})
function emit(value: object) {
  process.stdout.write(JSON.stringify(value) + '\n')
}
const started = performance.now()
const child = spawn(command, args, {
  env: { ...process.env, PORT: '0', PCTM_MODEL: resolve(fixturePath, 'model.pctm') },
  stdio: ['ignore', 'pipe', 'pipe'],
})
const ready = Promise.withResolvers<number>()
const agents = Array.from({ length: 32 }, () => new Agent({ keepAlive: true, maxSockets: 1 }))
for (const stream of [child.stdout, child.stderr]) {
  createInterface({ input: stream }).on('line', (line) => {
    const match = /LISTEN (\d+)/u.exec(line)
    if (match) ready.resolve(Number(match[1]))
    else process.stderr.write(line + '\n')
  })
}
child.on('error', ready.reject)
const exited = once(child, 'exit')
child.once('exit', (code) => {
  ready.reject(new Error('Example app exited with code ' + code))
})
const timeout = setTimeout(() => {
  ready.reject(new Error('App startup timed out'))
}, 120_000)
const rss = () =>
  Number(execFileSync('ps', ['-o', 'rss=', '-p', String(child.pid)], { encoding: 'utf8' }).trim()) /
  1024
try {
  const port = await ready.promise
  clearTimeout(timeout)
  const startup = performance.now() - started
  async function recommend(fixture: Fixture | undefined, lane: number) {
    assert(fixture)
    const agent = agents[lane]
    assert(agent)
    const body = JSON.stringify({
      history: fixture.history,
      excluded: fixture.excluded,
      limit: fixture.limit,
    })
    const start = performance.now()
    const req = request({
      host: '127.0.0.1',
      port,
      path: '/recommend',
      method: 'POST',
      agent,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      signal: AbortSignal.timeout(120_000),
    })
    req.end(body)
    const response: unknown = (await once(req, 'response'))[0]
    assert(response instanceof IncomingMessage)
    const payload: unknown = await json(response)
    const elapsed = performance.now() - start
    assert.equal(response.statusCode, 200)
    assert.deepEqual(items(payload), fixture.expected)
    return elapsed
  }
  const first = await recommend(fixtures[200], 0)
  emit({ startupMs: startup, firstMs: first, rssMiB: rss() })
  // oxlint-disable-next-line no-await-in-loop -- Check each fixture before measuring concurrency.
  for (const [i, fixture] of fixtures.entries()) await recommend(fixture, i % 32)
  emit({ matched: fixtures.length })
  for (let round = 0; round < 3; round++) {
    for (const concurrency of [1, 8, 32]) {
      let next = 0
      const times: number[] = []
      const start = performance.now()
      // oxlint-disable-next-line no-await-in-loop -- Keep timed batches separate.
      await Promise.all(
        Array.from({ length: concurrency }, async (_, lane) => {
          for (;;) {
            const i = next++
            if (i >= fixtures.length) break
            // oxlint-disable-next-line no-await-in-loop -- Each lane owns one outstanding request.
            times.push(await recommend(fixtures[(i * 137) % fixtures.length], lane))
          }
        }),
      )
      const rps = (times.length * 1000) / (performance.now() - start)
      times.sort((a, b) => a - b)
      const quantile = (p: number) => times[Math.ceil(times.length * p) - 1]
      emit({
        round,
        concurrency,
        requests: times.length,
        rps,
        p50Ms: quantile(0.5),
        p95Ms: quantile(0.95),
        p99Ms: quantile(0.99),
        rssMiB: rss(),
      })
    }
  }
} finally {
  clearTimeout(timeout)
  for (const agent of agents) agent.destroy()
  child.kill()
  await exited
}
