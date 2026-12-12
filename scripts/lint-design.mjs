/// <reference types="node" />
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { lint } from '@google/design.md/linter'

const filePath = 'DESIGN.md'
const { findings, designSystem } = lint(readFileSync(filePath, 'utf8'), { filePath })

for (const finding of findings) {
  if (finding.severity === 'info') continue
  process.stderr.write(`${filePath} [${finding.rule}] ${finding.message}\n`)
  process.exitCode = 1
}

for (const name of ['page', 'page-dark', 'button-primary']) {
  const properties = designSystem.components.get(name)?.properties
  for (const key of ['backgroundColor', 'textColor']) {
    const value = properties?.get(key)
    if (typeof value !== 'object' || value.type !== 'color') {
      throw new Error(`Missing ${name}.${key} in ${filePath}`)
    }
  }
}
