import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { Pctm, initSync } from '../engine/dist/engine.js'

initSync({ module: readFileSync('engine/dist/engine_bg.wasm') })
let model: Pctm | undefined
try {
  for await (const line of createInterface({ input: process.stdin })) {
    if (model) process.stdout.write(model.rank(line) + '\n')
    else model = Pctm.fit(line)
  }
} finally {
  model?.free()
}
