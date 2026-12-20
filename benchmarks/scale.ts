import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Recommender } from '@open-recommender/core'

const sizes = [1000, 10_000, 100_000, 1_000_000]
const historyLengths = [0, 5, 20, 200]
const samples = 100
const warmups = 20
const limit = 10
const groupSize = 10

type Score = ReturnType<Recommender['recommendWithScores']>
type Serving = { length: number; scores: Score[] }
type Model = Pick<Recommender, 'recommend' | 'recommendWithScores' | 'dispose'> & {
  serialize?: () => Uint8Array
}
type Core = {
  fit: (histories: string[][]) => Promise<Model>
  deserialize?: (bytes: Uint8Array) => Promise<Model>
}

function makeHistories(size: number) {
  return Array.from({ length: size / groupSize }, (_, group) =>
    Array.from({ length: groupSize }, (_value, position) =>
      String(group * groupSize + position + 1),
    ),
  ).flatMap((history, group) => (group % 4 === 0 ? [history, history] : [history]))
}

function query(size: number, length: number, i: number) {
  const start = i * 7919
  return {
    history: Array.from({ length }, (_value, position) =>
      String(((start + position * 7) % size) + 1),
    ),
    options: { limit, excluded: [String(((start + length * 7) % size) + 1)] },
  }
}

async function worker(directory: string, size: number) {
  const entry = pathToFileURL(resolve(directory, 'dist/index.js')).href
  const module: unknown = await import(entry)
  assert.ok(isCoreModule(module), 'Invalid core package')
  const { Recommender: Core } = module
  const histories = makeHistories(size)
  const fitStart = performance.now()
  const model = await Core.fit(histories)
  const fitMs = performance.now() - fitStart
  const serving = historyLengths.map((length) => {
    const timings: number[] = []
    const scores: Score[] = []
    for (let i = 0; i < warmups + samples; i++) {
      const { history, options } = query(size, length, i)
      const start = performance.now()
      const ids = model.recommend(history, options)
      const elapsedUs = (performance.now() - start) * 1000
      if (i < warmups) continue
      const scored = model.recommendWithScores(history, options)
      assert.deepEqual(
        ids,
        scored.map(([id]) => id),
      )
      assert.equal(new Set(ids).size, limit)
      assert.ok(ids.every((id) => !history.includes(id) && !options.excluded.includes(id)))
      timings.push(elapsedUs)
      scores.push(scored)
    }
    timings.sort((a, b) => a - b)
    const p50Us = timings[Math.ceil(samples * 0.5) - 1]
    const p95Us = timings[Math.ceil(samples * 0.95) - 1]
    assert.ok(p50Us !== undefined && p95Us !== undefined)
    return { length, p50Us, p95Us, scores }
  })
  const servingPeakRssKiB = process.resourceUsage().maxRSS
  const snapshot = await measureSnapshot(model, Core, size, serving)

  return {
    size,
    trainingHistories: histories.length,
    fitMs,
    serving: serving.map(({ length, p50Us, p95Us }) => ({ length, p50Us, p95Us })),
    rankedScoresSha256: createHash('sha256')
      .update(JSON.stringify(serving.map(({ scores }) => scores)))
      .digest('hex'),
    snapshot,
    servingPeakRssKiB,
    peakRssKiB: process.resourceUsage().maxRSS,
  }
}

async function measureSnapshot(model: Model, core: Core, size: number, serving: Serving[]) {
  try {
    if (!model.serialize || !core.deserialize) return null
    let start = performance.now()
    const bytes = model.serialize()
    const serializeMs = performance.now() - start
    model.dispose()
    start = performance.now()
    const restored = await core.deserialize(bytes)
    const restoreMs = performance.now() - start
    try {
      verifyRestored(restored, size, serving)
    } finally {
      restored.dispose()
    }
    return { bytes: bytes.byteLength, serializeMs, restoreMs }
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'PCTM snapshot exceeds 512 MiB') throw error
    return { error: error.message }
  } finally {
    model.dispose()
  }
}

function verifyRestored(model: Model, size: number, serving: Serving[]) {
  for (const { length, scores } of serving) {
    for (const [i, expected] of scores.entries()) {
      const { history, options } = query(size, length, i + warmups)
      assert.deepEqual(model.recommendWithScores(history, options), expected)
    }
  }
}

type Run = Awaited<ReturnType<typeof worker>>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isCoreModule(value: unknown): value is { Recommender: Core } {
  return (
    isRecord(value) &&
    typeof value['Recommender'] === 'function' &&
    'fit' in value['Recommender'] &&
    typeof value['Recommender'].fit === 'function'
  )
}

function isRun(value: unknown): value is Run {
  return (
    isRecord(value) &&
    ['size', 'trainingHistories', 'fitMs', 'servingPeakRssKiB', 'peakRssKiB'].every(
      (key) => typeof value[key] === 'number',
    ) &&
    typeof value['rankedScoresSha256'] === 'string' &&
    Array.isArray(value['serving']) &&
    value['serving'].every(
      (group: unknown) =>
        isRecord(group) &&
        ['length', 'p50Us', 'p95Us'].every((key) => typeof group[key] === 'number'),
    ) &&
    isSnapshotResult(value['snapshot'])
  )
}

function isSnapshotResult(value: unknown): value is Run['snapshot'] {
  return (
    value === null ||
    (isRecord(value) &&
      (typeof value['error'] === 'string' ||
        ['bytes', 'serializeMs', 'restoreMs'].every((key) => typeof value[key] === 'number')))
  )
}

function measure(directory: string) {
  return sizes.map((size) => {
    const child = spawnSync(
      process.execPath,
      [import.meta.filename, '--worker', directory, String(size)],
      {
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
      },
    )
    if (child.error) throw child.error
    assert.equal(
      child.status,
      0,
      `Benchmark failed for ${size} items (${child.signal ?? 'no signal'}): ${child.stderr}`,
    )
    const run: unknown = JSON.parse(child.stdout)
    assert.ok(isRun(run))
    return run
  })
}

function compare(baseline: Run, current: Run) {
  assert.equal(baseline.size, current.size)
  assert.equal(baseline.trainingHistories, current.trainingHistories)
  assert.equal(baseline.rankedScoresSha256, current.rankedScoresSha256)
  return {
    lists: historyLengths.length * samples,
    scores: historyLengths.length * samples * limit,
    rankedScoresSha256: current.rankedScoresSha256,
  }
}

function summarize(run: Run) {
  return {
    fitMs: run.fitMs,
    servingPeakRssKiB: run.servingPeakRssKiB,
    peakRssKiB: run.peakRssKiB,
    snapshot: run.snapshot,
    serving: run.serving.map(({ length, p50Us, p95Us }) => ({ length, p50Us, p95Us })),
  }
}

function buildInfo(directory: string) {
  const manifest: unknown = JSON.parse(readFileSync(resolve(directory, 'package.json'), 'utf8'))
  assert.ok(isRecord(manifest) && typeof manifest['version'] === 'string')
  const version = manifest['version']
  return {
    version,
    wasmSha256: createHash('sha256')
      .update(readFileSync(resolve(directory, 'dist/engine_bg.wasm')))
      .digest('hex'),
  }
}

function write(value: unknown) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n')
}

if (process.argv[2] === '--worker') {
  const [, , , directory, size] = process.argv
  assert.ok(directory)
  write(await worker(directory, Number(size)))
} else {
  const baselineDirectory = process.env['SCALE_BASELINE']
  assert.ok(baselineDirectory, 'Set SCALE_BASELINE to a previously built core 0.2 package')
  const baselineBuild = buildInfo(baselineDirectory)
  assert.equal(baselineBuild.version, '0.2.0')
  const baseline = measure(baselineDirectory)
  const currentBuild = buildInfo('core')
  assert.match(currentBuild.version, /^0[.][34][.]0$/u)
  const current = measure('core')
  write({
    cpu: cpus()[0]?.model,
    os: process.platform,
    release: release(),
    arch: process.arch,
    node: process.version,
    baseline: baselineBuild,
    current: currentBuild,
    samplesPerHistoryLength: samples,
    warmupsPerHistoryLength: warmups,
    limit,
    runs: current.map((run, index) => {
      const reference = baseline[index]
      assert.ok(reference)
      assert.ok(run.snapshot, 'Expected core 0.3 snapshot support')
      return {
        size: run.size,
        trainingHistories: run.trainingHistories,
        baseline: summarize(reference),
        current: summarize(run),
        parity: compare(reference, run),
      }
    }),
  })
}
