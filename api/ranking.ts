import type { Engine, Row } from '../runtime/engine.ts'
import { ApiError, DAY, RETENTION } from './store.ts'
import { integer, text, type signWith } from './policy.ts'

export const WEEK = 7 * DAY

export function modelState(
  state:
    | {
        version: number
        personalized: number
        revision: number
        trainedAt: number | null
        trainedRevision: number | null
      }
    | undefined,
  now: number,
) {
  if (!state) throw new ApiError('unavailable')
  const version = integer(state.version)
  const updated = state.trainedAt === null ? null : integer(state.trainedAt)
  const personalized = Boolean(state.personalized)
  const available = personalized && updated !== null && updated > now - RETENTION
  return {
    revision: integer(state.revision),
    personalized,
    version,
    modelVersion: available ? `v${version}` : null,
    trainedAt: updated === null ? null : new Date(updated).toISOString(),
    due:
      personalized &&
      state.revision !== state.trainedRevision &&
      (!available || updated <= now - WEEK),
  }
}

export function fit(engine: Engine, events: Iterable<{ userId: string; item: string }>) {
  const histories: string[][] = []
  const counts = new Map<string, number>()
  let history: string[] = []
  let user: string | undefined
  for (const { userId, item } of events) {
    if (user !== userId) {
      user = userId
      history = []
      histories.push(history)
    }
    counts.set(item, (counts.get(item) ?? 0) + 1)
    history.push(item)
  }
  if (!histories.length) return { records: [], payload: '[]' }
  // Each line is already DB-ready JSON. Only the final catalogue needs decoding.
  const lines = engine.trainStorage(histories).split('\n')
  const payload = lines.pop()
  if (!payload || lines.length !== counts.size) throw new ApiError('unavailable')
  const catalog = parsePairs(payload)
  if (catalog.length !== lines.length) throw new ApiError('unavailable')
  const records = catalog.map(([source, count], i) => {
    const row = lines[i]
    if (!row || counts.get(source) !== count) throw new ApiError('unavailable')
    counts.delete(source)
    return { source, payload: row }
  })
  return { records, payload }
}

function validateEdges(edges: [string, number][], catalog: Map<string, number>) {
  const seen = new Set<string>()
  for (const [item, score] of edges) {
    if (!catalog.has(item) || seen.has(item) || !Number.isFinite(score) || score <= 0)
      throw new ApiError('unavailable')
    seen.add(item)
  }
}

function isPair(pair: unknown): pair is [string, number] {
  return (
    Array.isArray(pair) &&
    pair.length === 2 &&
    typeof pair[0] === 'string' &&
    typeof pair[1] === 'number'
  )
}

function decode(
  record: { payload: string; checksum: string } | undefined,
  sign: (payload: string) => string,
) {
  if (!record || sign(record.payload) !== record.checksum) throw new ApiError('unavailable')
  return parsePairs(record.payload)
}

function parsePairs(payload: string) {
  const pairs: unknown = JSON.parse(payload)
  if (!Array.isArray(pairs) || !pairs.every(isPair)) throw new ApiError('unavailable')
  return pairs
}

type RecordData = { payload: string; checksum: string }

type VerifiedCatalog = ReturnType<typeof readCatalog> & {
  resident?: ResidentRows
  prepared?: ReturnType<NonNullable<Engine['prepare']>>
}

interface Ranking {
  version: number
  history: string[]
  limit: number
  excluded: string[]
  verified: VerifiedCatalog
  records: (RecordData & { source: string })[]
}

export function readCatalog(
  hash: ReturnType<typeof signWith>,
  version: number,
  record: RecordData | undefined,
) {
  const catalog = decode(record, (data) => hash('ml1m-catalog', version, data))
  const frequencies = new Map(catalog)
  if (
    !catalog.length ||
    frequencies.size !== catalog.length ||
    catalog.some(([, n]) => !Number.isSafeInteger(n) || n <= 0)
  )
    throw new ApiError('unavailable')
  return { catalog, frequencies }
}

// The Rust handle and its verified row keys have exactly the same lifetime.
// A hit needs byte-identical DB content, even if the stored signature is unchanged.
class ResidentRows {
  readonly entries = new Map<string, RecordData>()
  bytes = 0

  readonly reset: (retain: boolean) => void
  constructor(reset: (retain: boolean) => void) {
    this.reset = reset
    reset(true)
  }

  clear() {
    this.reset(true)
    this.entries.clear()
    this.bytes = 0
  }

  missing(records: Ranking['records']) {
    const pending = []
    for (const row of records) {
      const old = this.entries.get(row.source)
      if (old && old.payload === row.payload && old.checksum === row.checksum) continue
      if (old) {
        this.clear()
        return records
      }
      pending.push(row)
    }
    return pending
  }

  remember(rows: Ranking['records']) {
    for (const row of rows) {
      this.bytes += Buffer.byteLength(row.payload)
      this.entries.set(row.source, { payload: row.payload, checksum: row.checksum })
    }
    // Flush whole batches, never evict a row in the middle of a query.
    if (this.bytes > 4 * 1024 * 1024 || this.entries.size > 16384) this.clear()
  }
}

// One entry per open store. Histories and exclusions are always request-local.
export class CatalogCache {
  #entry: (RecordData & { version: number; verified: VerifiedCatalog }) | undefined

  clear() {
    this.#entry?.verified.prepared?.free()
    this.#entry = undefined
  }

  read(
    engine: Engine,
    hash: ReturnType<typeof signWith>,
    version: number,
    record: RecordData | undefined,
  ): VerifiedCatalog {
    const entry = this.#entry
    if (
      entry &&
      entry.version === version &&
      entry.checksum === record?.checksum &&
      entry.payload === record.payload
    )
      return entry.verified
    this.clear()
    if (!record) throw new ApiError('unavailable')
    const data = readCatalog(hash, version, record)
    // Bound retained input even for exceptionally long IDs. Larger models still work uncached.
    if (!engine.prepare || Buffer.byteLength(record.payload) > 2 * 1024 * 1024) return data
    const prepared = engine.prepare(data.catalog)
    const verified: VerifiedCatalog = { ...data, prepared }
    if (prepared.reset_rows)
      verified.resident = new ResidentRows(prepared.reset_rows.bind(prepared))
    this.#entry = { version, payload: record.payload, checksum: record.checksum, verified }
    return verified
  }
}

export function readEdges(
  hash: ReturnType<typeof signWith>,
  version: number,
  record: RecordData & { source: string },
  frequencies: Map<string, number>,
) {
  const edges = decode(record, (data) => hash('ml1m-row', version, record.source, data))
  validateEdges(edges, frequencies)
  return edges
}

export function rankFallback(engine: Engine, limit: number, popular: string[], seed: string[]) {
  return engine.rank({ history: [], rows: [], excluded: [], limit, popular, seed })
}

export function rankModel(engine: Engine, hash: ReturnType<typeof signWith>, input: Ranking) {
  const { version, history, limit, excluded, verified, records } = input
  const { catalog, frequencies } = verified
  // An interaction recorded after fitting may have no row. Every trained source must have one, even with no transitions.
  const expected = new Set(history.filter((item) => frequencies.has(item)))
  for (const record of records) {
    if (!expected.delete(text(record.source))) throw new ApiError('unavailable')
  }
  if (expected.size) throw new ApiError('unavailable')
  const pending = verified.resident?.missing(records) ?? records
  const rows: Row[] = pending.map((record) => [
    record.source,
    readEdges(hash, version, record, frequencies),
  ])
  try {
    const result = engine.rank(
      { history, rows, excluded, limit, popular: [], seed: [], pctm: { profile: 'ml1m', catalog } },
      verified.prepared,
    )

    validateRanking(result, frequencies, excluded, limit)
    verified.resident?.remember(pending)
    return result
  } catch (error) {
    verified.resident?.clear()
    throw error
  }
}

function validateRanking(
  result: ReturnType<Engine['rank']>,
  frequencies: Map<string, number>,
  excluded: string[],
  limit: number,
) {
  const blocked = new Set(excluded)
  let eligible = frequencies.size
  for (const item of blocked) if (frequencies.has(item)) eligible--
  if (
    result.items.length !== Math.min(limit, eligible) ||
    result.items.some((item) => blocked.has(item) || !frequencies.has(item)) ||
    result.strategy !== (result.items.length ? 'personalized' : 'empty')
  )
    throw new ApiError('unavailable')
}
