import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { paired } from '../scripts/paired.ts'

const cutoff = '2026-12-13T00:00:00Z'
const script = fileURLToPath(new URL('../scripts/compare.ts', import.meta.url))

function run(lines: string[], time = cutoff, source: 'file' | 'stdin' = 'file') {
  const input = lines.join('\n') + '\n'
  if (source === 'stdin') {
    const result = spawnSync(process.execPath, [script, '-', time], { encoding: 'utf8', input })
    assert.doesNotMatch(result.stdout + result.stderr, /private-/u)
    return result
  }

  const folder = mkdtempSync(join(tmpdir(), 'compare-'))
  const file = join(folder, 'events.jsonl')
  try {
    writeFileSync(file, input)
    const result = spawnSync(process.execPath, [script, file, time], { encoding: 'utf8' })
    assert.equal(readFileSync(file, 'utf8'), input)
    assert.doesNotMatch(result.stdout + result.stderr, /private-/u)
    return result
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

function line(user: string, item: string, days: number, eventId = `${user}:${item}:${days}`) {
  return JSON.stringify({
    userId: 'private-' + user,
    itemId: 'private-' + item,
    eventId: 'private-' + eventId,
    watchedAt: new Date(Date.parse(cutoff) + days * 86400000).toISOString(),
  })
}

void test('offline comparison has a fixed candidate pool, one target per user and no future leakage', () => {
  const input = [
    line('guide', 'target', -9),
    line('guide', 'source', -10),
    line('viewer', 'source', -2),
    line('viewer', 'source', -2),
    line('viewer', 'future', 1),
    line('viewer', 'target', 0),
    line('new', 'source', 0),
    line('unknown', 'source', -5),
    line('unknown', 'future', 0),
    line('unknown', 'target', 1),
    line('repeat', 'source', -3),
    line('repeat', 'source', 0),
    line('old', 'future', -28),
    ...Array.from({ length: 10 }, (_, n) => line(`peer-${n}`, `popular-${n}`, -2)),
  ]
  const first = run(input)
  assert.equal(first.status, 0, first.stderr)
  const report: unknown = JSON.parse(first.stdout)
  assert.deepEqual(report, {
    cutoff: '2026-12-13T00:00:00.000Z',
    training: { events: 15, users: 14, items: 12 },
    ignored: { duplicates: 1, outsideRetention: 1 },
    evaluation: {
      users: 4,
      eligible: 1,
      outsideCatalog: 1,
      excluded: { coldUser: 1, unknownItem: 1, repeat: 1 },
    },
    modelAvailable: true,
    popular: {
      hits: 0,
      personalized: 0,
      fromPopularity: 1,
      empty: 0,
      hitAt10: 0,
      ndcgAt10: 0,
      coverageAt10: 10 / 12,
    },
    pctm: {
      hits: 1,
      personalized: 1,
      fromPopularity: 0,
      empty: 0,
      hitAt10: 1,
      ndcgAt10: 1,
      coverageAt10: 10 / 12,
    },
    history: { '1-5': { eligible: 1, popularNdcgAt10: 0, pctmNdcgAt10: 1 } },
    paired: { better: 1, same: 0, worse: 0, ndcgDelta: 1, relativeGain: null, difference95: null },
    // The cold viewer hits the popular source in both runs. Unknown and repeat targets miss.
    allRequests: {
      users: 4,
      popular: {
        hits: 1,
        personalized: 0,
        fromPopularity: 4,
        empty: 0,
        hitAt10: 1 / 4,
        ndcgAt10: 1 / 4,
        coverageAt10: 11 / 12,
      },
      pctm: {
        hits: 2,
        personalized: 3,
        fromPopularity: 1,
        empty: 0,
        hitAt10: 2 / 4,
        ndcgAt10: 2 / 4,
        coverageAt10: 11 / 12,
      },
    },
  })
  const stdin = run(input, cutoff, 'stdin')
  assert.equal(stdin.status, 0, stdin.stderr)
  assert.equal(stdin.stdout, first.stdout)
  const later = Array.from({ length: 20 }, (_, n) => line('new', 'target', n + 1))
  assert.equal(run([...later, ...input.toReversed()]).stdout, first.stdout)
})

void test('no eligible users produces null metrics', () => {
  const result = run([line('new', 'target', 0)])
  assert.equal(result.status, 0, result.stderr)
  const report: unknown = JSON.parse(result.stdout)
  assert.partialDeepStrictEqual(report, {
    modelAvailable: false,
    evaluation: { eligible: 0, outsideCatalog: 1, excluded: { coldUser: 1, unknownItem: 0 } },
    paired: {
      better: 0,
      same: 0,
      worse: 0,
      ndcgDelta: null,
      relativeGain: null,
      difference95: null,
    },
    allRequests: {
      users: 1,
      popular: { hits: 0, empty: 1, hitAt10: 0, ndcgAt10: 0, coverageAt10: null },
      pctm: { hits: 0, empty: 1, hitAt10: 0, ndcgAt10: 0, coverageAt10: null },
    },
    popular: { hitAt10: null, ndcgAt10: null, coverageAt10: null },
    pctm: { hitAt10: null, ndcgAt10: null, coverageAt10: null },
  })
})

void test('invalid timestamps, malformed rows and conflicting IDs never echo the source data', () => {
  assert.equal(run([line('viewer', 'A', 0)], '2026-12-13').status, 1)
  const broken = run(['{"userId":"private-'])
  assert.equal(broken.status, 1)
  assert.match(broken.stderr, /line 1/u)
  const conflict = run([line('viewer', 'A', -1, 'x'), line('viewer', 'B', 0, 'x')])
  assert.equal(conflict.status, 1)
  assert.match(conflict.stderr, /line 2/u)
  const stdin = run([line('viewer', 'A', -1), '{"userId":"private-'], cutoff, 'stdin')
  assert.equal(stdin.status, 1)
  assert.equal(stdin.stdout, '')
  assert.match(stdin.stderr, /line 2/u)
})

void test('history bands count events, retain first targets and omit empty groups', () => {
  const input = [line('guide', 'B', -1)]
  for (const watches of [1, 5, 6, 20, 21, 201]) {
    const viewer = 'viewer-' + watches
    for (let i = 0; i < watches; i++) input.push(line(viewer, 'A', -1, viewer + '-' + i))
    input.push(line(viewer, 'B', 0, viewer + '-a'), line(viewer, 'A', 0, viewer + '-b'))
  }
  const result = run(input)
  assert.equal(result.status, 0, result.stderr)
  const report: unknown = JSON.parse(result.stdout)
  const group = { eligible: 2, popularNdcgAt10: 1, pctmNdcgAt10: 1 }
  assert.partialDeepStrictEqual(report, {
    evaluation: { eligible: 6 },
    history: { '1-5': group, '6-20': group, '21+': group },
    paired: { same: 6, ndcgDelta: 0, relativeGain: 0, difference95: null },
  })
})

void test('an exhausted catalog is empty even with a trained model', () => {
  const result = run([line('viewer', 'A', -1), line('viewer', 'A', 0)])
  assert.equal(result.status, 0, result.stderr)
  const report: unknown = JSON.parse(result.stdout)
  const empty = { hits: 0, personalized: 0, fromPopularity: 0, empty: 1, coverageAt10: 0 }
  assert.partialDeepStrictEqual(report, {
    modelAvailable: true,
    evaluation: { eligible: 0, excluded: { repeat: 1 } },
    allRequests: { users: 1, popular: empty, pctm: empty },
  })
})

void test('pairing preserves viewer-level differences even when both averages match', () => {
  const loss = { watches: 2, popular: 1, pctm: 0 }
  const win = { watches: 3, popular: 0, pctm: 1 }
  // With two viewers the only bootstrap means are -1, 0 and 1.
  assert.deepEqual(paired([loss, win]), {
    worse: 1,
    better: 1,
    same: 0,
    ndcgDelta: 0,
    relativeGain: 0,
    difference95: [-1, 1],
  })
  const equal = [
    { ...win, popular: 1 },
    { ...loss, popular: 0 },
  ]
  assert.equal(paired(equal).difference95, null)
  assert.equal(paired(equal).same, 2)
  assert.equal(paired([loss, loss]).relativeGain, -1)
  assert.equal(paired([win, win]).relativeGain, null)
})

void test('resampling is repeatable across uneven groups of wins, ties and losses', () => {
  const pairs = Array.from({ length: 31 }, (_, i) => ({
    watches: 5,
    popular: i % 4 === 1 ? 1 : 0,
    pctm: i % 3 === 0 ? 0.5 : 0,
  }))
  assert.deepEqual(paired(pairs), {
    better: 9,
    same: 14,
    worse: 8,
    ndcgDelta: -2.5 / 31,
    relativeGain: -2.5 / 8,
    difference95: [-8 / 31, 3 / 31],
  })
  assert.deepEqual(paired(pairs), paired(pairs))
})
