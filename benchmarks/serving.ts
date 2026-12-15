import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { signWith } from '../api/policy.ts'
import { CatalogCache, fit, rankModel } from '../api/ranking.ts'
import { engine, report } from './workload.ts'

const hash = signWith('benchmark')
function measure(size: number, strides: number) {
  const cache = new CatalogCache()
  const history = Array.from({ length: strides ? 20 : 1 }, (_, i) => String(i))
  const { records, payload } = strides
    ? fit(
        engine,
        Array.from({ length: size * 20 }, (_, i) => {
          const user = Math.floor(i / 20)
          return {
            userId: String(user),
            item: String((user + (i % 20) * (1 + (user % strides))) % size),
          }
        }),
      )
    : {
        records: [{ source: '0', payload: '[]' }],
        payload: JSON.stringify(Array.from({ length: size }, (_, i) => [String(i), 1])),
      }
  const checksum = hash('ml1m-catalog', 1, payload)
  const rows = records
    .filter(({ source }) => history.includes(source))
    .map((row) => ({
      source: row.source,
      payload: row.payload,
      checksum: hash('ml1m-row', 1, row.source, row.payload),
    }))
  const bytes = Buffer.from(payload)
  const run = () => {
    // Simulate a fresh DB value, without timing driver I/O or string creation.
    const record = { payload: bytes.toString(), checksum }
    const start = performance.now()
    const verified = cache.read(engine, hash, 1, record)
    const result = rankModel(engine, hash, {
      version: 1,
      history,
      excluded: history,
      limit: 10,
      verified,
      records: rows,
    })
    return { result, us: Math.round((performance.now() - start) * 1000), verified }
  }
  const first = run()
  const miss: number[] = []
  const hit: number[] = []
  const samples = strides ? 101 : 11
  for (let i = 0; i < samples + 3; i++) {
    if (strides) first.verified.resident?.clear()
    else cache.clear()
    const cold = run()
    const warm = run()
    assert.deepEqual(cold.result, first.result)
    assert.deepEqual(warm.result, first.result)
    if (i >= 3) {
      miss.push(cold.us)
      hit.push(warm.us)
    }
  }
  cache.clear()
  const median = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor(samples / 2)]
  return {
    size,
    strides,
    bytes: bytes.length,
    missUs: median(miss),
    repeatUs: median(hit),
    digest: createHash('sha256').update(JSON.stringify(first.result)).digest('hex'),
  }
}
process.stdout.write(
  report([measure(1000, 1), measure(1000, 37), measure(10000, 37), measure(180000, 0)]),
)
