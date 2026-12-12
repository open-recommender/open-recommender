import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const cutoff = '2026-12-13T00:00:00Z'
const script = fileURLToPath(new URL('../scripts/compare.ts', import.meta.url))

function run(lines: string[], time = cutoff) {
  const folder = mkdtempSync(join(tmpdir(), 'compare-'))
  const file = join(folder, 'events.jsonl')
  const input = lines.join('\n') + '\n'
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
    evaluation: { users: 4, eligible: 1, excluded: { coldUser: 1, unknownItem: 1, repeat: 1 } },
    modelAvailable: true,
    popular: { hits: 0, personalized: 0, hitAt10: 0, ndcgAt10: 0, coverageAt10: 10 / 12 },
    pctm: { hits: 1, personalized: 1, hitAt10: 1, ndcgAt10: 1, coverageAt10: 10 / 12 },
  })
  const later = Array.from({ length: 20 }, (_, n) => line('new', 'target', n + 1))
  assert.equal(run([...later, ...input.toReversed()]).stdout, first.stdout)
})

void test('no eligible users produces null metrics', () => {
  const result = run([line('new', 'target', 0)])
  assert.equal(result.status, 0, result.stderr)
  const report: unknown = JSON.parse(result.stdout)
  assert.partialDeepStrictEqual(report, {
    modelAvailable: false,
    evaluation: { eligible: 0 },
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
})
