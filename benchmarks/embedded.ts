import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Recommender } from '@open-recommender/core'
import { engine, report, summarize, wasm, workload } from './workload.ts'

assert.deepEqual(readFileSync('core/dist/engine_bg.wasm'), wasm, 'Rebuild core to match the engine')

async function measure(size: number) {
  const { histories, request } = workload(size)
  const model = await Recommender.fit(histories)
  const residentUs: number[] = []
  const engineUs: number[] = []
  try {
    for (let i = 0; i < 1100; i++) {
      const input = request(i)
      const { history } = input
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
        existing = engine.rank(input).items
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
process.stdout.write(report(runs) + '\n')
