import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { loadEngine } from '../runtime/engine.ts'

const engine = loadEngine(readFileSync('engine/dist/engine_bg.wasm'))
const native = (mode: string, input: string) =>
  execFileSync('target/release/recommender-engine', [mode], {
    input,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  }).trimEnd()

type Request = Parameters<typeof engine.rank>[0]
const ids = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((x: unknown) => typeof x === 'string')
function parseJson(line: string): unknown {
  return JSON.parse(line)
}
function dataset(line: string) {
  const data = parseJson(line)
  assert.ok(
    data &&
      typeof data === 'object' &&
      'histories' in data &&
      'popular' in data &&
      'minSupport' in data &&
      'width' in data,
  )
  assert.ok(Array.isArray(data.histories) && data.histories.every(ids) && ids(data.popular))
  assert.ok(typeof data.minSupport === 'number' && typeof data.width === 'number')
  const training = { histories: data.histories, minSupport: data.minSupport, width: data.width }
  const model = engine.train(training)
  const reference = parseJson(native('train', JSON.stringify(training)))
  assert.deepEqual(model, reference, 'Native and Wasm training results differ')
  return { map: new Map(model.rows), popular: data.popular }
}
function sample(line: string) {
  const data = parseJson(line)
  assert.ok(Array.isArray(data))
  const history: unknown = data[0]
  const expected: unknown = data[1]
  assert.ok(ids(history) && ids(expected))
  return { history, expected }
}

function prepare(model: ReturnType<typeof dataset>, history: string[]): Request {
  const recent = history.slice(-20)
  const seen = new Set(history)
  const rows: Request['rows'] = []
  for (const id of new Set(recent)) rows.push([id, model.map.get(id) ?? []])
  const popular: string[] = []
  for (const id of model.popular) {
    if (!seen.has(id)) popular.push(id)
    if (popular.length === 10) break
  }
  return { history: recent, excluded: history, rows, popular, seed: [], limit: 10 }
}

function flush(batch: string[], results: ReturnType<typeof engine.rank>[]) {
  const output = native('rank', batch.join('\n') + '\n')
    .split('\n')
    .map(parseJson)
  assert.deepEqual(output, results, 'Native and Wasm rankings differ')
  batch.length = 0
  results.length = 0
}

const replay = process.argv.includes('--replay')
let hits = 0
let dcg = 0
let model: ReturnType<typeof dataset> | undefined
let compared = 0
let mismatches = 0
let personalized = 0
let empty = 0
const queries: string[] = []
const results: ReturnType<typeof engine.rank>[] = []
for await (const line of createInterface({ input: process.stdin })) {
  if (!model) {
    model = dataset(line)
    continue
  }
  const { history, expected } = sample(line)
  const query = prepare(model, history)
  const result = engine.rank(query)
  if (result.strategy === 'personalized') personalized++
  if (result.items.length === 0) empty++
  if (replay) {
    const [target] = expected
    assert.ok(expected.length === 1 && target !== undefined && !history.includes(target))
    assert.ok(result.items.length === 10 && new Set(result.items).size === 10)
    assert.ok(result.items.every((id) => !history.includes(id)))
    const rank = result.items.indexOf(target)
    if (rank >= 0) {
      hits++
      dcg += 1 / Math.log2(rank + 2)
    }
  } else if (result.items.join(',') !== expected.join(',')) mismatches++
  compared++
  results.push(result)
  queries.push(JSON.stringify(query))
  if (queries.length === 256) flush(queries, results)
}
if (queries.length > 0) flush(queries, results)
assert.ok(compared > 0)
const report = replay
  ? { compared, hits, dcg, personalized }
  : { compared, mismatches, personalized, empty }
process.stdout.write(JSON.stringify(report) + '\n')
