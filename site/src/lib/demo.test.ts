import { trainLesson } from './lesson.ts'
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
    assert.ok(picks(data, watched, 0).items.every((item) => !watched.includes(item.id)))
  }
  const all = [...data.catalog.keys()]
  assert.deepEqual(picks(data, all, 0), { items: [], more: false })
  assert.equal(recommend(engine, data, all).strategy, 'empty')
})

await test('the fictional demo follows the upstream ML1M rankings, including unconnected items', () => {
  const data = example(engine)
  for (const [history, expected] of [
    [['1'], ['9', '13', '8', '10', '11', '7', '14', '16', '15', '6']],
    [
      ['1', '9'],
      ['13', '8', '10', '11', '7', '14', '16', '15', '6', '12'],
    ],
    [
      ['1', '2', '3'],
      ['7', '11', '15', '10', '14', '9', '13', '8', '16', '6'],
    ],
    [
      ['1', '2', '3', '4'],
      ['8', '7', '16', '11', '15', '10', '14', '9', '13', '12'],
    ],
  ] as [string[], string[]][]) {
    const { strategy, results } = recommend(engine, data, history)
    assert.equal(strategy, 'personalized')
    assert.deepEqual(
      results.map(({ item }) => item.id),
      expected,
    )
  }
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

await test('translating both demos preserves the watch choices, rankings and explanations', () => {
  for (const [en, ko] of [
    [example(engine), example(engine, true)],
    [readSnapshot(fixture(5)), readSnapshot(fixture(5), true)],
  ] as const) {
    const watched: string[] = []
    for (const id of en.catalog.keys()) {
      assert.notEqual(en.catalog.get(id)?.title, ko.catalog.get(id)?.title)
      assert.deepEqual(
        picks(en, watched, 0).items.map((v) => v.id),
        picks(ko, watched, 0).items.map((v) => v.id),
      )
      const ranking = [en, ko].map((data) =>
        recommend(engine, data, watched).results.map((row) => [
          row.item.id,
          row.popularRank,
          row.reason?.from.id,
          row.reason?.viewers,
        ]),
      )
      assert.deepEqual(ranking[0], ranking[1])
      watched.push(id)
    }
  }
})

await test('the last four candidates cannot repeat as a new page', () => {
  const data = example(engine)
  const pool = [...new Set([...data.starters, ...data.links.keys()])]
  assert.equal(picks(data, pool.slice(4), 0).more, false)
  assert.equal(picks(data, pool.slice(5), 0).more, true)
})

await test('snapshot videos need at least five watches as well as link support', () => {
  const snapshot = fixture(5)
  snapshot.meta[0][3] = 4
  assert.throws(() => readSnapshot(snapshot), /Insufficient watches/)
})

await test('unrecognized categories never become localized video titles', () => {
  const snapshot = fixture(5)
  for (const topic of ['unknown', 'constructor']) {
    snapshot.meta[0][1] = topic
    for (const ko of [true, false]) {
      assert.throws(() => readSnapshot(snapshot, ko), /Unknown video category/)
    }
  }
})

await test('the quickstart takes Seedlings from seventh among unseen videos to first', () => {
  for (const ko of [false, true]) {
    const data = example(engine, ko)
    const garden = recommend(engine, data, []).results[2]?.item
    assert.ok(garden)
    assert.equal(garden.title, ko ? '도시 정원' : 'City garden')
    const { results, strategy } = recommend(engine, data, [garden.id])
    assert.equal(strategy, 'personalized')
    assert.equal(results[0]?.item.title, ko ? '새싹 키우기' : 'Seedlings')
    assert.equal(results[0].popularRank, 7)
    assert.ok(results.every(({ item }) => item.id !== garden.id))
  }
})

await test('the lesson isolates recency and popularity without adding transitions', () => {
  const history = ['Interstellar', 'John Wick']
  const rank = trainLesson(engine, 0)
  assert.deepEqual(rank(history), ['Mad Max', 'The Martian'])
  assert.deepEqual(rank(history.toReversed()), ['The Martian', 'Mad Max'])
  for (const extra of [1, 2, 3, 4]) {
    assert.deepEqual(trainLesson(engine, extra)(history), ['The Martian', 'Mad Max'])
  }
})
