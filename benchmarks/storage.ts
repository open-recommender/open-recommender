import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { fit } from '../api/ranking.ts'
import { engine, report } from './workload.ts'

// Keep event count fixed while varying how many distinct neighbours each item has.
function measure(size: number, strides: number) {
  const events = Array.from({ length: size * 20 }, (_, i) => {
    const user = Math.floor(i / 20)
    const item = (user + (i % 20) * (1 + (user % strides))) % size
    return { userId: String(user), item: String(item + 1) }
  })
  const model = fit(engine, events)
  assert.equal(model.records.length, size)
  const sha256 = createHash('sha256').update(model.payload)
  for (const row of model.records) sha256.update(row.source).update(row.payload)
  const samples = Array.from({ length: 23 }, () => {
    const start = performance.now()
    const snapshot = fit(engine, events)
    const elapsed = performance.now() - start
    assert.equal(snapshot.records.length, size)
    return Math.round(elapsed * 1000)
  })
    .slice(2)
    .toSorted((a, b) => a - b)
  return { size, strides, sha256: sha256.digest('hex'), p50Us: samples[10], p95Us: samples[19] }
}

process.stdout.write(
  report([100, 1000, 10000].flatMap((size) => [measure(size, 1), measure(size, 37)])),
)
