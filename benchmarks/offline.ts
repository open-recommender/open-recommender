import assert from 'node:assert/strict'
import { validate } from '../scripts/baselines.ts'
import { report } from './workload.ts'

const start = 1_700_000_000_000
const users = 10_000

function measure(items: number) {
  const events = Array.from({ length: users * 10 }, (_, i) => {
    const user = i % users
    const step = Math.floor(i / users)
    return {
      userId: 'u' + ((user * 239) % users),
      itemId: 'i' + ((user * (13 + 2 * step) + step) % items),
      eventId: String(i),
      occurredAt: start + i,
    }
  })
  // Select the baseline using the ninth event. Skip the separate paired test.
  const select = () => validate(events, start + 8 * users, start + events.length, new Map())
  const selection = select()
  const samples = Array.from({ length: 13 }, () => {
    const before = performance.now()
    const result = select()
    const elapsed = performance.now() - before
    assert.deepEqual(result, selection)
    return Math.round(elapsed * 1000)
  }).slice(2)
  return { users, items, selection, p50Us: samples.toSorted((a, b) => a - b)[5] }
}

process.stdout.write(report([100, 1000, 10000].map(measure)))
