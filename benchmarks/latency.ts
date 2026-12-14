import assert from 'node:assert/strict'
import { engine, report, summarize, workload } from './workload.ts'

function measure(size: number) {
  const { train, request } = workload(size)
  const trainUs = Array.from({ length: 11 }, () => {
    const start = performance.now()
    const model = train()
    const elapsed = performance.now() - start
    assert.equal(model.rows.length, size)
    return Math.round(elapsed * 1000)
  })
  const samplesUs: number[] = []
  for (let i = 0; i < 1100; i++) {
    const input = request(i)
    const { history } = input
    const start = performance.now()
    const result = engine.rank(input)
    const elapsed = performance.now() - start
    assert.equal(result.strategy, 'personalized')
    assert.equal(new Set(result.items).size, 10)
    assert.ok(result.items.every((id) => !history.includes(id)))
    if (i >= 100) samplesUs.push(Math.round(elapsed * 1000))
  }
  return {
    size,
    trainUs,
    trainMedianUs: trainUs.toSorted((a, b) => a - b)[5],
    ...summarize(samplesUs),
  }
}

process.stdout.write(report([100, 1000, 10000].map(measure)))
