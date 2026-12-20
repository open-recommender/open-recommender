import { readFileSync } from 'node:fs'
import { Recommender } from '@open-recommender/core'

using model = await Recommender.load('model.pctm')
const options = { limit: 10, excluded: ['1', '2'] }
const bits = new DataView(new ArrayBuffer(4))
for (const line of readFileSync('queries', 'utf8').trim().split('\n')) {
  const history = line.split(' ')
  const start = process.hrtime.bigint()
  const items = model.recommendWithScores(history, options)
  const ns = process.hrtime.bigint() - start
  const values = items.map(([id, score]) => {
    bits.setFloat32(0, score)
    return `${id} ${bits.getUint32(0)}`
  })
  process.stdout.write(`${ns} ${values.join(' ')}\n`)
}
