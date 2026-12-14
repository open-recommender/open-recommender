import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { loadEngine, type Engine } from '../runtime/engine.ts'

export const wasm = readFileSync('engine/dist/engine_bg.wasm')
export const engine = loadEngine(wasm)

export function workload(size: number) {
  const catalog: [string, number][] = Array.from({ length: size }, (_, i) => [String(i + 1), 20])
  const histories = catalog.map((_, i) =>
    Array.from({ length: 20 }, (_value, j) => String(((i + j) % size) + 1)),
  )
  const train = () => engine.train({ histories, minSupport: 1, width: 0, profile: 'ml1m' })
  const rows = new Map(train().rows)

  function request(index: number): Parameters<Engine['rank']>[0] {
    const history = histories[(index * 37) % size]
    assert.ok(history)
    return {
      history,
      excluded: history,
      pctm: { profile: 'ml1m', catalog },
      rows: history.map((id) => [id, rows.get(id) ?? []]),
      popular: [],
      seed: [],
      limit: 10,
    }
  }
  return { histories, train, request }
}

export function summarize(samplesUs: number[]) {
  const sorted = samplesUs.toSorted((a, b) => a - b)
  return { p50Us: sorted[499], p95Us: sorted[949], samplesUs }
}

export function report(runs: unknown[]) {
  return JSON.stringify(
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
  )
}
