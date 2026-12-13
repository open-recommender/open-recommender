import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { loadEngine, type Engine } from '../runtime/engine.ts'

const wasm = readFileSync('engine/dist/engine_bg.wasm')
const engine = loadEngine(wasm)

function measure(size: number) {
  const catalog: [string, number][] = Array.from({ length: size }, (_, i) => [String(i + 1), 20])
  const histories = catalog.map((_, i) =>
    Array.from({ length: 20 }, (_value, j) => String(((i + j) % size) + 1)),
  )
  const train = () => engine.train({ histories, minSupport: 1, width: 0, profile: 'ml1m' })
  const rows = new Map(train().rows)
  const trainUs = Array.from({ length: 11 }, () => {
    const start = performance.now()
    const model = train()
    const elapsed = performance.now() - start
    assert.equal(model.rows.length, size)
    return Math.round(elapsed * 1000)
  })
  const samplesUs: number[] = []
  for (let i = 0; i < 1100; i++) {
    const history = histories[(i * 37) % size]
    assert.ok(history)
    const request: Parameters<Engine['rank']>[0] = {
      history,
      excluded: history,
      pctm: { profile: 'ml1m', catalog },
      rows: history.map((id) => [id, rows.get(id) ?? []]),
      popular: [],
      seed: [],
      limit: 10,
    }
    const start = performance.now()
    const result = engine.rank(request)
    const elapsed = performance.now() - start
    assert.equal(result.strategy, 'personalized')
    assert.equal(new Set(result.items).size, 10)
    assert.ok(result.items.every((id) => !history.includes(id)))
    if (i >= 100) samplesUs.push(Math.round(elapsed * 1000))
  }
  const sorted = samplesUs.toSorted((a, b) => a - b)
  return {
    size,
    trainUs,
    trainMedianUs: trainUs.toSorted((a, b) => a - b)[5],
    p50Us: sorted[499],
    p95Us: sorted[949],
    samplesUs,
  }
}

process.stdout.write(
  JSON.stringify(
    {
      cpu: cpus()[0]?.model,
      os: process.platform,
      release: release(),
      arch: process.arch,
      node: process.version,
      wasmSha256: createHash('sha256').update(wasm).digest('hex'),
      runs: [100, 1000, 10000].map(measure),
    },
    null,
    2,
  ),
)
