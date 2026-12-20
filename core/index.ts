import { closeSync, fstatSync, openSync, readSync, writeSync, unlinkSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { Pctm, initSync } from '#engine'

export type Profile = 'ml1m' | 'ml20m' | 'beauty' | 'sports' | 'toys'
export interface Options {
  readonly limit?: number
  readonly excluded?: readonly string[]
}

let ready: Promise<void> | undefined

async function initialize() {
  const module = await readFile(new URL('./engine_bg.wasm', import.meta.url))
  initSync({ module })
}

// wasm-bindgen exposes Rust Result errors as strings.
function call<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    if (typeof error === 'string') throw new Error(error, { cause: error })
    throw error
  }
}

/** One immutable in-memory model. Keep it for multiple queries and dispose when done. */
export class Recommender {
  #model: Pctm | undefined

  private constructor(model: Pctm) {
    this.#model = model
  }

  /** Each inner list is one user's interactions, oldest first. */
  static async fit(histories: readonly (readonly string[])[], profile: Profile = 'ml1m') {
    const input = JSON.stringify({ histories, profile })
    ready ??= initialize()
    await ready
    return new Recommender(call(() => Pctm.fit(input)))
  }

  /** Restore a trusted snapshot. The digest detects damage, not impersonation. */
  static async deserialize(bytes: Uint8Array) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected a Uint8Array')
    if (bytes.byteLength > 512 * 1024 * 1024) throw new RangeError('Snapshot exceeds 512 MiB')
    ready ??= initialize()
    await ready
    return new Recommender(call(() => Pctm.deserialize(bytes)))
  }

  /** Read a trusted snapshot from disk without buffering the entire file. */
  static async load(path: string) {
    ready ??= initialize()
    await ready
    const fd = openSync(path, 'r')
    try {
      const { size } = fstatSync(fd)
      if (size > 512 * 1024 * 1024) throw new RangeError('Snapshot exceeds 512 MiB')
      return new Recommender(call(() => Pctm.load({ read: (chunk) => readSync(fd, chunk) }, size)))
    } finally {
      closeSync(fd)
    }
  }

  /** Stream to a new private file. Existing files are never overwritten. */
  save(path: string): void {
    const model = this.#active()
    const fd = openSync(path, 'wx', 0o600)
    try {
      call(() => {
        model.save({ write: (chunk) => writeSync(fd, chunk) })
      })
    } catch (error) {
      unlinkSync(path)
      throw error
    } finally {
      closeSync(fd)
    }
  }

  /** Copy this model into a portable snapshot independent of its lifetime. */
  serialize(): Uint8Array {
    const model = this.#active()
    return call(() => model.serialize())
  }

  #active() {
    const model = this.#model
    if (!model) throw new Error('Model has been disposed')
    return model
  }

  recommend(history: readonly string[], options: Options = {}): string[] {
    return this.#rank(history, options, false, (item): item is string => typeof item === 'string')
  }

  recommendWithScores(history: readonly string[], options: Options = {}): [string, number][] {
    return this.#rank(history, options, true, isScore)
  }

  #rank<T>(
    history: readonly string[],
    options: Options,
    withScores: boolean,
    valid: (value: unknown) => value is T,
  ): T[] {
    const model = this.#active()
    for (const key of Object.keys(options)) {
      if (key !== 'limit' && key !== 'excluded')
        throw new TypeError(`Unknown recommendation option "${key}". Use limit or excluded.`)
    }
    const { limit = 10, excluded = [] } = options
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      throw new RangeError('limit must be an integer from 1 to 50')
    const input = JSON.stringify({ history, limit, excluded, withScores })
    const items: unknown = JSON.parse(call(() => model.rank(input)))
    if (!Array.isArray(items) || !items.every(valid)) throw new Error('Invalid ranking')
    return items
  }

  dispose(): void {
    this.#model?.free()
    this.#model = undefined
  }

  [Symbol.dispose](): void {
    this.dispose()
  }
}

function isScore(value: unknown): value is [string, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'string' &&
    Number.isFinite(value[1])
  )
}
