import { parseProfile, type Engine, type Row } from '../runtime/engine.ts'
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
  const lines = engine.trainStorage(histories)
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
  const profile = engine.profile ?? 'ml1m'
  return { records, payload: profile === 'ml1m' ? payload : profile + '\n' + payload }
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
  if (!record || hash('ml1m-catalog', version, record.payload) !== record.checksum)
    throw new ApiError('unavailable')
  const separator = record.payload.indexOf('\n')
  const profile = parseProfile(separator < 0 ? 'ml1m' : record.payload.slice(0, separator))
  const catalog = parsePairs(record.payload.slice(separator + 1))
  const frequencies = new Map(catalog)
  if (
    !catalog.length ||
    frequencies.size !== catalog.length ||
    catalog.some(([, n]) => !Number.isSafeInteger(n) || n <= 0)
  )
    throw new ApiError('unavailable')
  return { catalog, frequencies, profile }
}

// The Rust handle and its verified row keys have exactly the same lifetime.
// A hit needs byte-identical DB content, even if the stored signature is unchanged.
class ResidentRows {
  readonly entries = new Map<string, RecordData>()
  bytes = 0

  readonly reset: (retain: boolean) => void
  readonly maxBytes: number
  constructor(reset: (retain: boolean) => void, maxBytes: number) {
    this.maxBytes = maxBytes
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
    if (this.bytes > this.maxBytes || this.entries.size > 16384) this.clear()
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
    // Share the existing 6 MiB payload budget. Bound the Rust index separately.
    const mib = 1024 * 1024
    const bytes = Buffer.byteLength(record.payload)
    if (!engine.prepare || bytes > 4 * mib || data.catalog.length > 200_000) return data
    const prepared = engine.prepare(
      record.payload.slice(record.payload.indexOf('\n') + 1),
      data.profile,
    )
    const verified: VerifiedCatalog = { ...data, prepared }
    if (prepared.reset_rows)
      verified.resident = new ResidentRows(
        prepared.reset_rows.bind(prepared),
        Math.min(4 * mib, 6 * mib - bytes),
      )
    this.#entry = { version, payload: record.payload, checksum: record.checksum, verified }
    return verified
  }
}

function signedRow(
  hash: ReturnType<typeof signWith>,
  version: number,
  record: RecordData & { source: string },
) {
  if (hash('ml1m-row', version, record.source, record.payload) !== record.checksum)
    throw new ApiError('unavailable')
  return record.payload
}

export function readEdges(
  hash: ReturnType<typeof signWith>,
  version: number,
  record: RecordData & { source: string },
  frequencies: Map<string, number>,
) {
  const edges = parsePairs(signedRow(hash, version, record))
  validateEdges(edges, frequencies)
  return edges
}

export function rankFallback(engine: Engine, limit: number, popular: string[], seed: string[]) {
  return engine.rank({ history: [], rows: [], excluded: [], limit, popular, seed })
}

function additionalExclusions({ history, excluded, records, verified }: Ranking) {
  const { frequencies } = verified
  // An interaction recorded after fitting may have no row. Every trained source must have one, even with no transitions.
  const expected = new Set(history.filter((item) => frequencies.has(item)))
  // Rust blocks history too. Avoid scanning a longer exclusion list just to save a few IDs.
  const extra =
    excluded.length <= history.length ? excluded.filter((id) => !expected.has(id)) : excluded
  for (const record of records) {
    if (!expected.delete(text(record.source))) throw new ApiError('unavailable')
  }
  if (expected.size) throw new ApiError('unavailable')
  return extra
}

export function rankModel(engine: Engine, hash: ReturnType<typeof signWith>, input: Ranking) {
  const { version, history, limit, excluded, verified, records } = input
  const { catalog, frequencies } = verified
  const extra = additionalExclusions(input)
  const pending = verified.resident?.missing(records) ?? records
  const rows: Row[] = []
  const stored: [string, string][] = []
  for (const record of pending) {
    if (verified.prepared) stored.push([record.source, signedRow(hash, version, record)])
    else rows.push([record.source, readEdges(hash, version, record, frequencies)])
  }
  try {
    const result = engine.rank(
      {
        history,
        rows,
        ...(stored.length ? { stored } : {}),
        excluded: extra,
        limit,
        popular: [],
        seed: [],
        pctm: { profile: verified.profile, catalog },
      },
      verified.prepared,
    )

    validateRanking(result, frequencies, excluded, limit)
    verified.resident?.remember(pending)
    return result
  } catch {
    verified.resident?.clear()
    throw new ApiError('unavailable')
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
