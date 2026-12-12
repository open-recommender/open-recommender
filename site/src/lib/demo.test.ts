import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { loadEngine } from '../../../runtime/engine.ts'
import { example, picks, recommend } from './demo.ts'
import { readSnapshot } from './snapshot.ts'

const engine = loadEngine(
  readFileSync(new URL('../../../engine/dist/engine_bg.wasm', import.meta.url)),
)

await test('the bundled sample starts with popularity and excludes every watched video', () => {
  const data = example(engine)
  const { results, strategy } = recommend(engine, data, [])
  assert.equal(strategy, 'popular')
  assert.deepEqual(
    results.map((row) => row.item.id),
    [...data.catalog.keys()].slice(0, 10),
  )
  assert.notDeepEqual(picks(data, [], 0), picks(data, [], 1))
  const watched: string[] = []
  for (const id of data.starters) {
    watched.push(id)
    const ranking = recommend(engine, data, watched)
    const items = ranking.results.map((row) => row.item.id)
    assert.equal(new Set(items).size, items.length)
    assert.ok(items.every((item) => !watched.includes(item)))
    assert.ok(picks(data, watched, 0).every((item) => !watched.includes(item.id)))
  }
  const all = [...data.catalog.keys()]
  assert.deepEqual(picks(data, all, 0), [])
  assert.equal(recommend(engine, data, all).strategy, 'empty')
})

function fixture(viewers: number) {
  return {
    meta: { 0: [321, '영화', 14, 70], 1: [789, '예술', 30, 51], 2: [456, '코미디', 15, 90] },
    order: [2, 0, 1],
    rows: { 0: [[1, 1.2, viewers]] },
    kernels: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [i + 1, [1]])),
  }
}

await test('snapshot rows use external IDs, preserve support and exclude rare edges', () => {
  assert.throws(() => readSnapshot(fixture(4)), /Invalid demo link/)
  const data = readSnapshot(fixture(5))
  const { results, strategy } = recommend(engine, data, ['321'])
  assert.equal(strategy, 'personalized')
  assert.deepEqual(
    results.map((row) => row.item.id),
    ['789', '456'],
  )
  assert.equal(results[0]?.popularRank, 2)
  assert.equal(results[0].reason?.viewers, 5)
  assert.equal(results[0].reason.from.title, 'Film')
  assert.equal(results[1]?.reason, undefined)
})
