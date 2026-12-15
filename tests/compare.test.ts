import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { validate } from '../scripts/baselines.ts'
import { paired } from '../scripts/paired.ts'

import { baseline_keys, initSync } from '../engine/dist/engine.js'
initSync({ module: readFileSync(new URL('../engine/dist/engine_bg.wasm', import.meta.url)) })

void test('offline tie keys match Node SHA-256 in input order', () => {
  const ids = ['a', '한글', '😀', 'a', 'a ', '\uE000', '𐀀', 'e\u0301', 'é']
  const expected = Buffer.concat(ids.map((id) => hash('sha256', id, 'buffer')))
  assert.deepEqual(Buffer.from(baseline_keys(JSON.stringify(ids))), expected)
  assert.equal(baseline_keys('[]').length, 0)
  assert.throws(() => baseline_keys('[1]'))
})

const cutoff = '2026-12-13T00:00:00Z'
const script = fileURLToPath(new URL('../scripts/compare.ts', import.meta.url))

function run(lines: string[], time = cutoff, source: 'file' | 'stdin' = 'file', ...args: string[]) {
  const input = lines.join('\n') + '\n'
  if (source === 'stdin') {
    const result = spawnSync(process.execPath, [script, '-', time, ...args], {
      encoding: 'utf8',
      input,
    })
    assert.doesNotMatch(result.stdout + result.stderr, /private-/u)
    return result
  }

  const folder = mkdtempSync(join(tmpdir(), 'compare-'))
  const file = join(folder, 'events.jsonl')
  try {
    writeFileSync(file, input)
    const result = spawnSync(process.execPath, [script, file, time, ...args], { encoding: 'utf8' })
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
    occurredAt: new Date(Date.parse(cutoff) + days * 86400000).toISOString(),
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
    // The cold user hits the popular source in both runs. Unknown and repeat targets miss.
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

void test('comparison rejects a missing or ambiguous timestamp without printing a report', () => {
  const training = line('user', 'source', -1)
  const target = line('user', 'target', 0)
  for (const invalid of [
    target.replace('occurredAt', 'watchedAt'),
    target.replace(/,"occurredAt":"[^"]*"/u, ''),
    target.slice(0, -1) + `,"watchedAt":"${new Date(cutoff).toISOString()}"}`,
    target.slice(0, -1) + ',"watchedAt":null}',
  ]) {
    const result = run([training, invalid])
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /line 2/u)
  }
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

void test('validation selects on earlier data and refits the winner at the test cutoff', () => {
  const args = ['--validate-from', '2026-12-09T09:00:00+09:00']
  const fit = [
    line('validation', 'source', -30),
    line('boundary', 'source', -32),
    line('test', 'source', -5),
    line('guide', 'validation-target', -4.25),
    ...Array.from({ length: 10 }, (_, n) => [
      line(`peer-${n}`, `popular-${n}`, -6),
      line(`peer-${n}`, `popular-${n}`, -5),
    ]).flat(),
    line('validation', 'validation-target', -4, 'validation-a'),
    line('validation', 'source', -4, 'validation-b'),
    line('boundary', 'validation-target', -3.5),
    line('guide', 'test-target', -3),
    line('guide', 'source', -2),
    line('second-guide', 'test-target', -0.25),
  ]
  const input = [
    ...fit,
    line('test', 'test-target', 0, 'test-a'),
    line('test', 'validation-target', 0, 'test-b'),
  ]
  const primary = run(input)
  const result = run(input, cutoff, 'file', ...args)
  assert.equal(primary.status, 0, primary.stderr)
  assert.equal(result.status, 0, result.stderr)
  const parsed: unknown = JSON.parse(result.stdout)
  assert.ok(parsed && typeof parsed === 'object' && 'validation' in parsed)
  const { validation, ...report } = parsed
  assert.deepEqual(report, JSON.parse(primary.stdout))
  const selection = {
    from: '2026-12-09T00:00:00.000Z',
    eligible: 1,
    ndcgAt10: { week: 0, day: 1, last: 0 },
    selected: 'day',
  }
  assert.partialDeepStrictEqual(validation, {
    ...selection,
    test: {
      hits: 1,
      hitAt10: 1,
      ndcgAt10: 1,
      empty: 0,
      paired: { difference95: null },
      passes: null,
    },
  })

  const stdin = run([line('test', 'source', 1), ...input.toReversed()], cutoff, 'stdin', ...args)
  assert.equal(stdin.status, 0, stdin.stderr)
  assert.equal(stdin.stdout, result.stdout)
  const noTest = run(fit, cutoff, 'file', ...args)
  assert.equal(noTest.status, 0, noTest.stderr)
  assert.partialDeepStrictEqual(JSON.parse(noTest.stdout), {
    validation: { ...selection, test: null },
  })

  const noValidation = run(input, cutoff, 'file', '--validate-from', '2026-12-12T21:00:00Z')
  assert.equal(noValidation.status, 0, noValidation.stderr)
  assert.partialDeepStrictEqual(JSON.parse(noValidation.stdout), {
    evaluation: { eligible: 1 },
    validation: {
      from: '2026-12-12T21:00:00.000Z',
      eligible: 0,
      ndcgAt10: { week: null, day: null, last: null },
      selected: null,
      test: null,
    },
  })
})

void test('last-interaction transitions skip seen successors and fill from seven-day popularity', () => {
  const input = [
    line('guide', 'A', -14, '1'),
    line('guide', 'B', -14, '2'),
    line('validation', 'A', -6),
    line('validation', 'B', -5),
    line('test', 'B', -3),
    line('test', 'A', -2),
    line('other', 'C', -1),
    line('test', 'C', 0),
  ]
  // B is outside both popularity windows at validation. At test time the user
  // already knows B, so the weekly fallback supplies C.
  const result = run(input.toReversed(), cutoff, 'stdin', '--validate-from', '2026-12-08T00:00:00Z')
  assert.equal(result.status, 0, result.stderr)
  assert.partialDeepStrictEqual(JSON.parse(result.stdout), {
    validation: {
      eligible: 1,
      selected: 'last',
      ndcgAt10: { week: 0, day: 0, last: 1 },
      test: { hits: 1, ndcgAt10: 1, passes: null },
    },
  })
})

void test('validation rejects malformed flags and requires a start before the test cutoff', () => {
  for (const args of [
    ['--validate-from'],
    ['--validate-from', 'private-invalid'],
    ['--validate-from', '2026-12-12T00:00:00'],
    ['--validate-from', cutoff],
    ['--validate-from', '2026-12-14T00:00:00Z'],
    ['--unexpected', '2026-12-12T00:00:00Z'],
    ['--validate-from', '2026-12-12T00:00:00Z', '--validate-from', '2026-12-12T00:00:00Z'],
  ]) {
    const result = run([], cutoff, 'file', ...args)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.ok(result.stderr)
  }
})

void test('the validation decision needs both a relative gain and a positive paired lower bound', () => {
  const end = Date.parse(cutoff)
  const day = 86_400_000
  const from = end - 2 * day
  const rows = Array.from({ length: 20 }, (_, i) => ({
    eventId: String(i),
    userId: String(i),
    itemId: 'A',
    occurredAt: from - day,
  }))
  const history = [
    ...rows,
    { eventId: 'a', userId: 'guide', itemId: 'B', occurredAt: from - day },
    { eventId: 'b', userId: '0', itemId: 'B', occurredAt: from },
    ...['c', 'd', 'e'].map((eventId) => ({
      eventId,
      userId: 'guide',
      itemId: 'C',
      occurredAt: from,
    })),
  ]
  // All validation methods tie on B. At test time C outranks B in weekly popularity.
  function decide(win: number, loss: number) {
    const scores = new Map(
      rows
        .slice(1)
        .map(
          ({ userId }, i) =>
            [userId, { target: 'B', eventCount: 1, score: i < 14 ? win : loss }] as const,
        ),
    )
    const result = validate(history, from, end, scores)
    assert.equal(result.selected, 'week')
    assert.ok(result.test)
    return result.test
  }
  assert.equal(decide(1, 0.5).passes, true)
  assert.equal(decide(1, 0).passes, false)
  assert.equal(decide(0.65, 0.64).passes, false)
  assert.equal(decide(1, 1).passes, null)
})

void test('invalid timestamps, malformed rows and conflicting IDs never echo the source data', () => {
  assert.equal(run([line('viewer', 'A', 0)], '2026-12-13').status, 1)
  const broken = run(['{"userId":"private-'])
  assert.equal(broken.status, 1)
  assert.match(broken.stderr, /line 1/u)
  for (const changed of [
    line('viewer', 'B', -1, 'x'),
    line('other', 'A', -1, 'x'),
    line('viewer', 'A', 0, 'x'),
  ]) {
    const conflict = run([line('viewer', 'A', -1, 'x'), changed])
    assert.equal(conflict.status, 1)
    assert.match(conflict.stderr, /line 2/u)
  }
  const stdin = run([line('viewer', 'A', -1), '{"userId":"private-'], cutoff, 'stdin')
  assert.equal(stdin.status, 1)
  assert.equal(stdin.stdout, '')
  assert.match(stdin.stderr, /line 2/u)
})

void test('history bands count events, retain first targets and omit empty groups', () => {
  const input = [line('guide', 'B', -1)]
  for (const eventCount of [1, 5, 6, 20, 21, 201]) {
    const user = 'user-' + eventCount
    for (let i = 0; i < eventCount; i++) input.push(line(user, 'A', -1, user + '-' + i))
    input.push(line(user, 'B', 0, user + '-a'), line(user, 'A', 0, user + '-b'))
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

void test('pairing preserves user-level differences even when both averages match', () => {
  const loss = { eventCount: 2, popular: 1, pctm: 0 }
  const win = { eventCount: 3, popular: 0, pctm: 1 }
  // With two users the only bootstrap means are -1, 0 and 1.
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
    eventCount: 5,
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

await test('invalid UTF-8 cannot silently change a comparison target', () => {
  const input = Buffer.from(line('user', 'source', -1) + '\n' + line('viewer', 'target', 0))
  input[input.indexOf('target')] = 0xff
  const result = spawnSync(process.execPath, [script, '-', cutoff], { input, encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /UTF-8/u)
  assert.doesNotMatch(result.stderr, /private-/u)
})
