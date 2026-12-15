import { initSync, rank, train, train_storage, PreparedCatalog } from '../engine/dist/engine.js'

export type Profile = 'ml1m' | 'ml20m' | 'beauty' | 'sports' | 'toys'
export function parseProfile(value: string = 'ml1m'): Profile {
  if (
    value === 'ml1m' ||
    value === 'ml20m' ||
    value === 'sports' ||
    value === 'beauty' ||
    value === 'toys'
  )
    return value
  throw new Error('Invalid PCTM_PROFILE')
}

export type Row = [string, [string, number][]]
export type Strategy = 'personalized' | 'popular' | 'seed' | 'empty'
export interface Engine {
  readonly profile?: Profile
  prepare?(
    payload: string,
    profile?: Profile,
  ): Pick<PreparedCatalog, 'rank' | 'free'> & Partial<Pick<PreparedCatalog, 'reset_rows'>>
  trainStorage(histories: string[][]): string[]
  train(input: { histories: string[][]; minSupport: number; width: number; profile?: Profile }): {
    rows: Row[]
    frequencies: number[]
  }
  rank(
    input: {
      pctm?: { profile: Profile; catalog: [string, number][] }
      history: string[]
      rows: Row[]
      stored?: [string, string][]
      popular: string[]
      seed: string[]
      excluded: string[]
      limit: number
    },
    prepared?: Pick<PreparedCatalog, 'rank'>,
  ): { items: string[]; strategy: Strategy }
}

function validRow(row: unknown): row is Row {
  if (!Array.isArray(row)) return false
  const key: unknown = row[0]
  const list: unknown = row[1]
  return (
    row.length === 2 &&
    typeof key === 'string' &&
    Array.isArray(list) &&
    list.every((entry: unknown) => {
      if (!Array.isArray(entry)) return false
      const item: unknown = entry[0]
      const score: unknown = entry[1]
      return (
        entry.length === 2 &&
        typeof item === 'string' &&
        typeof score === 'number' &&
        Number.isFinite(score) &&
        score > 0
      )
    })
  )
}

function validStrategy(value: unknown): value is Strategy {
  return value === 'personalized' || value === 'popular' || value === 'seed' || value === 'empty'
}

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string')
}

const engine: Engine = {
  trainStorage(histories) {
    return train_storage(JSON.stringify(histories), this.profile ?? 'ml1m')
  },
  train(input) {
    const result: unknown = JSON.parse(train(JSON.stringify(input)))
    if (
      typeof result === 'object' &&
      result !== null &&
      'rows' in result &&
      Array.isArray(result.rows) &&
      result.rows.every(validRow) &&
      'frequencies' in result &&
      Array.isArray(result.frequencies) &&
      result.frequencies.length === result.rows.length &&
      result.frequencies.every(
        (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0,
      )
    ) {
      return { rows: result.rows, frequencies: result.frequencies }
    }
    throw new Error('Engine returned an invalid model')
  },
  prepare(payload, profile = 'ml1m') {
    return PreparedCatalog.prepare(`{"profile":"${profile}","catalog":${payload}}`)
  },
  rank(input, prepared) {
    if (prepared) {
      const { history, excluded, rows, stored, limit } = input
      const items: unknown = JSON.parse(
        prepared.rank(JSON.stringify({ history, excluded, rows, stored, limit })),
      )
      if (!isIdList(items) || items.length > limit)
        throw new Error('Engine returned an invalid ranking')
      return { items, strategy: items.length ? 'personalized' : 'empty' }
    }
    const result: unknown = JSON.parse(rank(JSON.stringify(input)))
    if (
      typeof result === 'object' &&
      result !== null &&
      'items' in result &&
      'strategy' in result &&
      validStrategy(result.strategy) &&
      isIdList(result.items) &&
      result.items.length <= input.limit
    ) {
      return { items: result.items, strategy: result.strategy }
    }
    throw new Error('Engine returned an invalid ranking')
  },
}

// Workers supply a compiled module. Browser and Node callers can pass bytes.
// The module contains only pure synchronous operations. Never hold project state here.
export function loadEngine(
  source: WebAssembly.Module | BufferSource,
  profile: Profile = 'ml1m',
): Engine {
  initSync({ module: source })
  return { ...engine, profile }
}
