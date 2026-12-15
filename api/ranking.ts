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
  // Only the final catalogue needs decoding.
  const lines = engine.trainStorage(histories)
  const payload = lines.pop()
  if (typeof payload !== 'string' || !payload || lines.length !== counts.size)
    throw new ApiError('unavailable')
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

type StoredRow = { source: string; payload: string | Uint8Array; checksum: string }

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
  records: StoredRow[]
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
  // Match Profile::max_history. Exclusions still use every retained event.
  const historyLimit = profile === 'ml1m' || profile === 'ml20m' ? 200 : 50
  return { catalog, frequencies, profile, historyLimit }
}

// The Rust handle and its verified row keys have exactly the same lifetime.
// A hit needs byte-identical DB content, even if the stored signature is unchanged.
class ResidentRows {
  readonly entries = new Map<string, StoredRow>()
  bytes = 0

  readonly reset: (retain: boolean) => void
  readonly maxBytes: number
  readonly evict: ((ids: string[]) => void) | undefined
  constructor(
    reset: (retain: boolean) => void,
    maxBytes: number,
    evict: ((ids: string[]) => void) | undefined,
  ) {
    this.evict = evict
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
      if (
        old &&
        old.checksum === row.checksum &&
        (old.payload === row.payload ||
          (old.payload instanceof Uint8Array &&
            row.payload instanceof Uint8Array &&
            Buffer.compare(old.payload, row.payload) === 0))
      ) {
        this.entries.delete(row.source)
        this.entries.set(row.source, old)
        continue
      }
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
      // Copy binary views so a small cached row never retains a complete training frame.
      this.entries.set(
        row.source,
        typeof row.payload === 'string' ? row : { ...row, payload: new Uint8Array(row.payload) },
      )
    }
    // Eviction happens only after the entire query has succeeded.
    if (this.bytes <= this.maxBytes && this.entries.size <= 16384) return
    if (!this.evict) {
      this.clear()
      return
    }
    const expired: string[] = []
    for (const [id, record] of this.entries) {
      if (this.bytes <= this.maxBytes && this.entries.size <= 16384) break
      this.bytes -= Buffer.byteLength(record.payload)
      this.entries.delete(id)
      expired.push(id)
    }
    this.evict(expired)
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
        prepared.evict_rows?.bind(prepared),
      )
    this.#entry = { version, payload: record.payload, checksum: record.checksum, verified }
    return verified
  }
}

function signedRow(hash: ReturnType<typeof signWith>, version: number, record: StoredRow) {
  if (hash('ml1m-row', version, record.source, record.payload) !== record.checksum)
    throw new ApiError('unavailable')
  const { payload } = record
  // Verify each row boundary before concatenating a signed batch for Wasm.
  if (payload instanceof Uint8Array) {
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
    if (
      payload.length < 5 ||
      payload[0] !== 1 ||
      5 + 8 * view.getUint32(1, true) !== payload.length
    )
      throw new ApiError('unavailable')
  }
  return payload
}

export function readEdges(
  hash: ReturnType<typeof signWith>,
  version: number,
  record: StoredRow,
  frequencies: Map<string, number>,
  catalog: [string, number][],
) {
  const payload = signedRow(hash, version, record)
  if (payload instanceof Uint8Array) {
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
    const edges: [string, number][] = []
    let previous = -1
    for (let offset = 5; offset < payload.length; offset += 8) {
      const index = view.getUint32(offset, true)
      const score = view.getFloat32(offset + 4, true)
      const target = catalog[index]
      if (!target || index <= previous || !Number.isFinite(score) || score <= 0)
        throw new ApiError('unavailable')
      edges.push([target[0], score])
      previous = index
    }
    return edges
  }
  const edges = parsePairs(payload)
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

function rankingRows(
  hash: ReturnType<typeof signWith>,
  version: number,
  verified: VerifiedCatalog,
  pending: StoredRow[],
) {
  const { catalog, frequencies } = verified
  const rows: Row[] = []
  const stored: [string, string][] = []
  const sources: string[] = []
  const chunks: Uint8Array[] = []
  for (const record of pending) {
    if (
      !verified.prepared ||
      (typeof record.payload !== 'string' && !verified.prepared.rank_packed)
    ) {
      rows.push([record.source, readEdges(hash, version, record, frequencies, catalog)])
      continue
    }
    const payload = signedRow(hash, version, record)
    if (typeof payload === 'string') stored.push([record.source, payload])
    else {
      sources.push(record.source)
      chunks.push(payload)
    }
  }
  return {
    rows,
    ...(stored.length ? { stored } : {}),
    ...(chunks.length ? { packed: { sources, bytes: Buffer.concat(chunks) } } : {}),
  }
}

export function rankModel(engine: Engine, hash: ReturnType<typeof signWith>, input: Ranking) {
  const { version, history, limit, excluded, verified, records } = input
  const { catalog, frequencies } = verified
  const extra = additionalExclusions(input)
  const pending = verified.resident?.missing(records) ?? records
  try {
    const result = engine.rank(
      {
        history,
        ...rankingRows(hash, version, verified, pending),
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
