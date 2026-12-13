import { sql } from 'drizzle-orm'
import type { Row } from '../runtime/engine.ts'
import { immediate, integer, text, type Project } from './database.ts'
import { ApiError, DAY, RETENTION, type Recommendation } from './store.ts'

const WEEK = 7 * DAY

export function current({ queries }: Project, now: number) {
  const state = queries.current.get()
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

export function refreshPopularity({ db, id }: Project, now: number) {
  db.run(sql`WITH ordered AS MATERIALIZED (
    SELECT item, row_number() OVER (ORDER BY count(*) DESC, tie, item) AS rank
    FROM events e JOIN items i ON i.project=e.project AND i.id=e.item
    WHERE e.project=${id} AND e.watched>${now - WEEK} AND i.blocked=0
    GROUP BY item
  )
  UPDATE items SET popular=(SELECT rank FROM ordered WHERE item=items.id)
  WHERE project=${id} AND (popular IS NOT NULL OR id IN (SELECT item FROM ordered))`)
}

function trainingSet({ db, id }: Project, now: number) {
  const histories: string[][] = []
  const catalog = new Map<string, number>()
  let history: string[] = []
  let user: string | undefined
  // Stream the training set without materializing every event in memory.
  const events = db.$client
    .prepare(`
    SELECT user, item FROM events e JOIN items i ON e.project=i.project AND e.item=i.id
    WHERE e.project=? AND e.watched>? AND i.blocked=0
    ORDER BY user, watched, event`)
    .iterate(id, now - RETENTION)
  for (const event of events) {
    if (user !== event['user']) {
      user = text(event['user'])
      history = []
      histories.push(history)
    }
    const item = text(event['item'])
    history.push(item)
    catalog.set(item, (catalog.get(item) ?? 0) + 1)
  }
  return { histories, catalog }
}

function validateEdges(edges: [string, number][], catalog: Map<string, number>) {
  const seen = new Set<string>()
  for (const [item, score] of edges) {
    if (!catalog.has(item) || seen.has(item) || !Number.isFinite(score) || score <= 0)
      throw new ApiError('unavailable')
    seen.add(item)
  }
}

function encode(rows: Row[], catalog: Map<string, number>) {
  const records = []
  const frequencies = new Map<string, number>()
  for (const [source, edges] of rows) {
    const count = catalog.get(source)
    if (!count || frequencies.has(source)) throw new ApiError('unavailable')
    frequencies.set(source, count)
    validateEdges(edges, catalog)
    records.push({ source, payload: JSON.stringify(edges) })
  }
  if (frequencies.size !== catalog.size) throw new ApiError('unavailable')
  return { records, payload: JSON.stringify([...frequencies]) }
}

export function train(project: Project, now: number, scheduled = false) {
  const { db, id, engine, hash, queries } = project
  const state = current(project, now)
  if (scheduled && !state.due) return { modelVersion: state.modelVersion }
  const { histories, catalog } = trainingSet(project, now)
  const rows = catalog.size
    ? engine.train({ histories, minSupport: 1, width: 0, profile: 'ml1m' }).rows
    : []
  const snapshot = encode(rows, catalog)
  const version = state.version + 1
  const trainedAt = catalog.size ? now : null
  // Train without a write lock. Compare both counters before replacing the entire snapshot.
  return db.transaction(() => {
    const update =
      db.run(sql`UPDATE projects SET personalized=1, trained_at=${trainedAt}, trained_revision=revision, version=${version}
      WHERE id=${id} AND revision=${state.revision} AND version=${state.version}`)
    if (!update.changes) throw new ApiError('unavailable')
    db.run(sql`DELETE FROM model_catalog WHERE project=${id}`)
    if (catalog.size) {
      queries.publishCatalog.run({
        version,
        payload: snapshot.payload,
        checksum: hash('ml1m-catalog', version, snapshot.payload),
      })
    }
    for (const { source, payload } of snapshot.records) {
      queries.publish.run({
        version,
        source,
        payload,
        checksum: hash('ml1m-row', version, source, payload),
      })
    }
    refreshPopularity(project, now)
    return { modelVersion: catalog.size ? `v${version}` : null }
  }, immediate)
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
  const pairs: unknown = JSON.parse(record.payload)
  if (!Array.isArray(pairs) || !pairs.every(isPair)) throw new ApiError('unavailable')
  return pairs
}

function readSnapshot({ queries, hash }: Project, version: number, history: string[]) {
  const catalog = decode(queries.catalog.get({ version }), (data) =>
    hash('ml1m-catalog', version, data),
  )
  const frequencies = new Map(catalog)
  if (
    !catalog.length ||
    frequencies.size !== catalog.length ||
    catalog.some(([, n]) => !Number.isSafeInteger(n) || n <= 0)
  )
    throw new ApiError('unavailable')
  // A watch recorded after fitting may have no row. Every trained source must have one, even with no transitions.
  const expected = new Set(history.filter((item) => frequencies.has(item)))
  const rows: Row[] = []
  const records = queries.relations.all({ version, history: JSON.stringify(history) })
  for (const record of records) {
    const source = text(record.source)
    if (!expected.delete(source)) throw new ApiError('unavailable')
    const edges = decode(record, (data) => hash('ml1m-row', version, source, data))
    validateEdges(edges, frequencies)
    rows.push([source, edges])
  }
  if (expected.size) throw new ApiError('unavailable')
  return { catalog, frequencies, rows }
}

function rankPctm(
  project: Project,
  version: number,
  history: string[],
  request: { user: string; cutoff: number; limit: number },
) {
  const { queries, engine } = project
  const { catalog, frequencies, rows } = readSnapshot(project, version, history)
  const { user, cutoff, limit } = request
  const excluded = queries.excluded.all({ user, cutoff }).map((row) => text(row.id))
  const result = engine.rank({
    history,
    rows,
    excluded,
    limit,
    popular: [],
    seed: [],
    pctm: { profile: 'ml1m', catalog },
  })
  for (const item of excluded) frequencies.delete(item)
  if (
    result.items.length !== Math.min(limit, frequencies.size) ||
    result.items.some((item) => !frequencies.has(item)) ||
    result.strategy !== (result.items.length ? 'personalized' : 'empty')
  )
    throw new ApiError('unavailable')
  return result
}

export function rank(project: Project, user: string, limit: number, now: number): Recommendation {
  const { queries, engine } = project
  const cutoff = now - RETENTION
  const state = current(project, now)
  const history = state.modelVersion
    ? queries.history
        .all({ user, cutoff })
        .map((row) => text(row.item))
        .toReversed()
    : []
  const result = history.length
    ? rankPctm(project, state.version, history, { user, cutoff, limit })
    : engine.rank({
        history: [],
        rows: [],
        excluded: [],
        limit,
        popular: queries.popular.all({ user, cutoff, limit }).map((row) => text(row.id)),
        seed: queries.seedList.all({ user, cutoff, limit }).map((row) => text(row.id)),
      })
  // Check against the live catalogue before committing usage or retry receipts.
  const { items } = result
  if (
    items.length > limit ||
    new Set(items).size !== items.length ||
    queries.ineligible.get({ items: JSON.stringify(items), user, cutoff })
  )
    throw new ApiError('unavailable')
  return { ...result, modelVersion: history.length ? state.modelVersion : null }
}
