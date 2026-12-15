import type { Hash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import type { InteractionEvent } from '../api/store.ts'
import { parseInteraction } from '../api/input.ts'

export class InputError extends Error {}

export function sameInteraction(a: InteractionEvent, b: InteractionEvent) {
  return a.userId === b.userId && a.itemId === b.itemId && a.occurredAt === b.occurredAt
}

// Decode strictly across chunk boundaries. Replacement characters can merge distinct IDs.
async function* decode(source: AsyncIterable<Buffer>, digest?: Hash) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  try {
    for await (const chunk of source) {
      digest?.update(chunk)
      yield decoder.decode(chunk, { stream: true })
    }
    decoder.decode()
  } catch {
    throw new InputError('Cannot read input as UTF-8')
  }
}

export async function* events(path: string, digest?: Hash) {
  const source = path === '-' ? process.stdin : createReadStream(path)
  const input = Readable.from(decode(source, digest))
  let position = 0
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      position++
      try {
        const value: unknown = JSON.parse(line)
        yield { position, ...parseInteraction(value) }
      } catch {
        // JSON syntax errors can contain the raw input.
        throw new InputError(`Invalid input at line ${position}`)
      }
    }
  } finally {
    input.destroy()
  }
}
