import type { Hash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { parseWatch } from '../api/input.ts'

export class InputError extends Error {}

export async function* events(path: string, digest?: Hash) {
  const input = path === '-' ? process.stdin : createReadStream(path)
  if (digest) input.on('data', (chunk: Buffer) => digest.update(chunk))
  let position = 0
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      position++
      try {
        const value: unknown = JSON.parse(line)
        yield { position, ...parseWatch(value) }
      } catch {
        // JSON syntax errors can contain the raw input.
        throw new InputError(`Invalid input at line ${position}`)
      }
    }
  } finally {
    input.destroy()
  }
}
