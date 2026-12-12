import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { initSync, rank, train } from '../engine/dist/engine.js'

initSync({ module: readFileSync('engine/dist/engine_bg.wasm') })

const training = '{"histories":[["A","B"],["A","C"]],"minSupport":1,"width":100}'
const rows = '[["A",[["B",0.7],["C",0.5],["D",0.4]]]]'
const request = (model: string) =>
  `{"history":["A"],"rows":${model},"popular":["C","D"],"seed":["E"],"excluded":["B"],"limit":2}`

void test('truncated requests and unsupported versions are rejected without trapping Wasm', () => {
  for (const [run, input] of [
    [rank, request(rows)],
    [train, training],
  ] as const) {
    for (let i = 0; i < input.length; i++) {
      assert.throws(
        () => run(input.slice(0, i)),
        (error: unknown) => typeof error === 'string',
      )
    }
    assert.throws(
      () => run(input.replace('{', '{"version":99,')),
      (error: unknown) => typeof error === 'string',
    )
    assert.doesNotThrow(() => run(input))
  }
})

void test('single-bit model changes preserve deterministic selection or return a validation error', () => {
  for (let i = 0; i < rows.length; i++) {
    for (let bit = 0; bit < 8; bit++) {
      const changed = String.fromCharCode(rows.charCodeAt(i) ^ (1 << bit))
      const input = request(rows.slice(0, i) + changed + rows.slice(i + 1))
      let output: string
      try {
        output = rank(input)
      } catch (error) {
        assert.equal(typeof error, 'string')
        continue
      }
      assert.equal(rank(input), output)
      const result: unknown = JSON.parse(output)
      assert.ok(
        result && typeof result === 'object' && 'items' in result && Array.isArray(result.items),
      )
      const items: unknown[] = result.items
      assert.equal(items.length, 2)
      assert.equal(new Set(items).size, 2)
      assert.ok(items.every((id) => typeof id === 'string' && id !== 'A' && id !== 'B'))
    }
  }
  assert.deepEqual(JSON.parse(rank(request(rows))), { items: ['C', 'D'], strategy: 'personalized' })
})
