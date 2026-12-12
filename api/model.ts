import type { Row } from '../runtime/engine.ts'
import { integer, text, type Project } from './database.ts'
import { ApiError, DAY, RETENTION, type Recommendation } from './store.ts'

const WEEK = 7 * DAY

export function current({ sql, id }: Project, now: number) {
  const state = sql.get`
    SELECT revision, personalized, trained_revision, trained_at, version,
      EXISTS(SELECT 1 FROM model WHERE project=${id} AND version=projects.version) AS active
    FROM projects WHERE id=${id}`
  if (!state) throw new ApiError('unavailable')
  const version = integer(state['version'])
  const updated = state['trained_at'] === null ? null : integer(state['trained_at'])
  const personalized = Boolean(state['personalized'])
  const available =
    personalized && Boolean(state['active']) && updated !== null && updated > now - RETENTION
  return {
    revision: integer(state['revision']),
    personalized,
    version,
    modelVersion: available ? `v${version}` : null,
    trainedAt: updated === null ? null : new Date(updated).toISOString(),
    due:
      personalized &&
      state['revision'] !== state['trained_revision'] &&
      (!available || updated <= now - WEEK),
  }
}

export function refreshPopularity({ sql, id }: Project, now: number) {
  sql.run`WITH ordered AS MATERIALIZED (
    SELECT item, row_number() OVER (ORDER BY count(*) DESC, tie, item) AS rank
    FROM events e JOIN items i ON i.project=e.project AND i.id=e.item
    WHERE e.project=${id} AND e.watched>${now - WEEK} AND i.blocked=0
    GROUP BY item
  )
  UPDATE items SET popular=(SELECT rank FROM ordered WHERE item=items.id)
  WHERE project=${id} AND (popular IS NOT NULL OR id IN (SELECT item FROM ordered))`
}

function trainingSet({ sql, id }: Project, now: number) {
  const histories: string[][] = []
  const catalog = new Set<string>()
  let history: string[] = []
  let user: string | undefined
  const events = sql.iterate`
    SELECT user, item FROM events e JOIN items i ON e.project=i.project AND e.item=i.id
    WHERE e.project=${id} AND e.watched>${now - RETENTION} AND i.blocked=0
    ORDER BY user, watched, event`
  for (const event of events) {
    if (user !== event['user']) {
      user = text(event['user'])
      history = []
      histories.push(history)
    }
    const item = text(event['item'])
    history.push(item)
    catalog.add(item)
  }
  return { histories, catalog }
}

function encode(rows: Row[], catalog: Set<string>) {
  const records = []
  const sources = new Set<string>()
  for (const [source, edges] of rows) {
    if (!catalog.has(source) || sources.has(source) || edges.length > 100)
      throw new ApiError('unavailable')
    sources.add(source)
    const seen = new Set<string>()
    for (const [item, score] of edges) {
      if (!catalog.has(item) || seen.has(item) || !Number.isFinite(score) || score <= 0)
        throw new ApiError('unavailable')
      seen.add(item)
    }
    if (edges.length) records.push({ source, payload: JSON.stringify(edges) })
  }
  return records
}

export function train(project: Project, now: number, scheduled = false) {
  const { sql, id, engine, hash, write } = project
  const state = current(project, now)
  if (scheduled && !state.due) return { modelVersion: state.modelVersion }
  const { histories, catalog } = trainingSet(project, now)
  const rows = histories.some((history) => history.length > 1)
    ? engine.train({ histories, minSupport: 1, width: 100 }).rows
    : []
  const records = encode(rows, catalog)
  const version = state.version + 1
  // Train without a write lock. A deletion or competing publication invalidates the snapshot.
  return write(() => {
    const update = sql.run`UPDATE projects SET personalized=1, trained_at=${now}, trained_revision=revision, version=${version}
      WHERE id=${id} AND revision=${state.revision} AND version=${state.version}`
    if (!update.changes) throw new ApiError('unavailable')
    for (const { source, payload } of records) {
      sql.run`INSERT INTO model(project,version,source,payload,checksum)
        VALUES(${id},${version},${source},${payload},${hash('model', version, source, payload)})`
    }
    sql.run`DELETE FROM model WHERE project=${id} AND version<${version - 1}`
    refreshPopularity(project, now)
    return { modelVersion: records.length ? `v${version}` : null }
  })
}

function isEdge(pair: unknown): pair is [string, number] {
  return (
    Array.isArray(pair) &&
    pair.length === 2 &&
    typeof pair[0] === 'string' &&
    typeof pair[1] === 'number'
  )
}

function relations({ sql, id, hash }: Project, version: number, history: string[]): Row[] | null {
  const rows: Row[] = []
  const records = sql.all`SELECT source,payload,checksum FROM model
    WHERE project=${id} AND version=${version} AND source IN (SELECT value FROM json_each(${JSON.stringify(history)}))`
  for (const record of records) {
    const source = text(record['source'])
    const payload = text(record['payload'])
    if (hash('model', version, source, payload) !== record['checksum']) return null
    const edges: unknown = JSON.parse(payload)
    if (!Array.isArray(edges) || !edges.every(isEdge)) return null
    rows.push([source, edges])
  }
  return rows
}

function ineligible({ sql, id }: Project, user: string, cutoff: number, items: string[]) {
  if (!items.length) return []
  return sql.all`SELECT value FROM json_each(${JSON.stringify(items)})
    WHERE NOT EXISTS(SELECT 1 FROM items WHERE project=${id} AND id=value AND blocked=0)
    OR EXISTS(SELECT 1 FROM events WHERE project=${id} AND user=${user} AND item=value AND watched>${cutoff})`.map(
    (row) => text(row['value']),
  )
}

function fallbacks({ sql, id }: Project, user: string, cutoff: number, limit: number) {
  const popular =
    sql.all`SELECT id FROM items WHERE project=${id} AND blocked=0 AND popular IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM events WHERE project=${id} AND user=${user} AND item=items.id AND watched>${cutoff})
    ORDER BY popular LIMIT ${limit}`.map((row) => text(row['id']))
  const seed = sql.all`SELECT id FROM items WHERE project=${id} AND blocked=0 AND seed IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM events WHERE project=${id} AND user=${user} AND item=items.id AND watched>${cutoff})
    ORDER BY seed LIMIT ${limit}`.map((row) => text(row['id']))
  return { popular, seed }
}

export function rank(project: Project, user: string, limit: number, now: number): Recommendation {
  const { sql, id, engine } = project
  const cutoff = now - RETENTION
  const state = current(project, now)
  const history =
    sql.all`SELECT item FROM events WHERE project=${id} AND user=${user} AND watched>${cutoff}
    ORDER BY watched DESC,event DESC LIMIT 20`
      .map((row) => text(row['item']))
      .toReversed()
  const rows = state.modelVersion ? relations(project, state.version, history) : null
  const candidates = rows?.flatMap(([, edges]) => edges.map(([item]) => item)) ?? []
  const excluded = ineligible(project, user, cutoff, candidates)
  const result = engine.rank({
    history,
    rows: rows ?? [],
    excluded,
    limit,
    ...fallbacks(project, user, cutoff, limit),
  })
  // Fail closed even if the engine returns a malformed or ineligible recommendation.
  const { items } = result
  if (
    items.length > limit ||
    new Set(items).size !== items.length ||
    ineligible(project, user, cutoff, items).length
  ) {
    throw new ApiError('unavailable')
  }
  return { ...result, modelVersion: rows === null ? null : state.modelVersion }
}
