import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { Recommender } from '@open-recommender/core'
import { loadEngine, type Engine } from '../runtime/engine.ts'

const wasm = readFileSync('engine/dist/engine_bg.wasm')
const engine = loadEngine(wasm)
assert.deepEqual(readFileSync('core/dist/engine_bg.wasm'), wasm, 'Rebuild core to match the engine')

function summarize(samplesUs: number[]) {
  const sorted = samplesUs.toSorted((a, b) => a - b)
  return { p50Us: sorted[499], p95Us: sorted[949], samplesUs }
}

async function measure(size: number) {
  const catalog: [string, number][] = Array.from({ length: size }, (_, i) => [String(i + 1), 20])
  const histories = catalog.map((_, i) =>
    Array.from({ length: 20 }, (_value, j) => String(((i + j) % size) + 1)),
  )
  const rows = new Map(engine.train({ histories, minSupport: 1, width: 0, profile: 'ml1m' }).rows)
  const model = await Recommender.fit(histories)
  const residentUs: number[] = []
  const engineUs: number[] = []
  try {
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
      let resident: string[] = []
      let existing: string[] = []
      let residentElapsed = 0
      let engineElapsed = 0
      const runResident = () => {
        const start = performance.now()
        resident = model.recommend(history, { limit: 10 })
        residentElapsed = performance.now() - start
      }
      const runEngine = () => {
        const start = performance.now()
        existing = engine.rank(request).items
        engineElapsed = performance.now() - start
      }
      if (i % 2 === 0) {
        runResident()
        runEngine()
      } else {
        runEngine()
        runResident()
      }
      assert.deepEqual(resident, existing)
      assert.equal(new Set(resident).size, 10)
      assert.ok(resident.every((id) => !history.includes(id)))
      if (i >= 100) {
        residentUs.push(Math.round(residentElapsed * 1000))
        engineUs.push(Math.round(engineElapsed * 1000))
      }
    }
  } finally {
    model.dispose()
  }
  return { size, resident: summarize(residentUs), engine: summarize(engineUs) }
}

// Run sizes sequentially so their workloads do not compete.
const runs = [await measure(100), await measure(1000), await measure(10000)]
process.stdout.write(
  JSON.stringify(
    {
      cpu: cpus()[0]?.model,
      os: process.platform,
      release: release(),
      arch: process.arch,
      node: process.version,
      wasmSha256: createHash('sha256').update(wasm).digest('hex'),
      runs,
    },
    null,
    2,
  ) + '\n',
)
