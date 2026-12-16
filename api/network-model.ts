import { sql } from 'drizzle-orm'
import type { Engine } from '../runtime/engine.ts'
import type { Session } from './network-db.ts'
import { integer, text, type signWith } from './policy.ts'
import { fit, modelState, rankModel, type CatalogCache, rankFallback, WEEK } from './ranking.ts'
import { ApiError, RETENTION, type Recommendation } from './store.ts'

export interface Project {
  cache: CatalogCache
  tx: Session
  pg: boolean
  id: string
  engine: Engine
  hash: ReturnType<typeof signWith>
}

// PostgreSQL sends BIGINT and COUNT as decimal strings. Never round a quota or timestamp.
export function number(value: unknown) {
  return integer(typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : value)
}

export function utf8(value: unknown) {
  if (!Buffer.isBuffer(value)) throw new ApiError('unavailable')
  return value.toString('utf8')
}

function storedPayload(value: unknown) {
  if (!Buffer.isBuffer(value)) throw new ApiError('unavailable')
  return value[0] === 1 ? value : value.toString('utf8')
}

export async function state(tx: Session, id: string, now: number, lock?: 'share' | 'update') {
  let clause = sql.empty()
  if (lock === 'share') clause = sql`FOR SHARE`
  if (lock === 'update') clause = sql`FOR UPDATE`
  const [row] = await tx.execute(
    sql`SELECT revision,personalized,version,trained_at,trained_revision
    FROM reco_projects WHERE id=${id} ${clause}`,
    'objects',
  )
  if (!row) throw new ApiError('unavailable')
  return modelState(
    {
      revision: number(row['revision']),
      personalized: number(row['personalized']),
      version: number(row['version']),
      trainedAt: row['trained_at'] === null ? null : number(row['trained_at']),
      trainedRevision: row['trained_revision'] === null ? null : number(row['trained_revision']),
    },
    now,
  )
}

// Aggregate the last week once. Only changed counts need writes under the project lock.
export async function refresh({ tx, id, pg }: Project, now: number) {
  const views = sql`SELECT item,COUNT(*) AS n FROM reco_events
    WHERE project=${id} AND watched>${now - WEEK} GROUP BY item`
  if (pg) {
    await tx.execute(sql`WITH views AS (${views}), counts AS (
      SELECT i.id,v.n FROM reco_items i LEFT JOIN views v ON v.item=i.id
      WHERE i.project=${id} AND i.blocked=0 AND i.popular IS DISTINCT FROM v.n
    ) UPDATE reco_items i SET popular=c.n FROM counts c
      WHERE i.project=${id} AND i.id=c.id`)
  } else {
    await tx.execute(sql`UPDATE reco_items i LEFT JOIN (${views}) v ON v.item=i.id
      SET i.popular=v.n WHERE i.project=${id} AND i.blocked=0 AND NOT (i.popular <=> v.n)`)
  }
}

function* interactions(events: Record<string, unknown>[]) {
  for (const event of events) yield { userId: text(event['viewer']), item: utf8(event['item']) }
}

export async function trainSnapshot(tx: Session, id: string, engine: Engine, now: number) {
  const events = await tx.execute(
    sql`SELECT e.viewer,e.item FROM reco_events e
    JOIN reco_items i ON i.project=e.project AND i.id=e.item
    WHERE e.project=${id} AND e.watched>${now - RETENTION} AND i.blocked=0
    ORDER BY e.viewer,e.watched,e.event_id`,
    'objects',
  )
  return fit(engine, interactions(events))
}

export async function publish(
  { tx, id, hash }: Project,
  version: number,
  now: number,
  snapshot: ReturnType<typeof fit>,
) {
  const available = snapshot.records.length > 0
  await tx.execute(sql`UPDATE reco_projects SET personalized=1,trained_at=${available ? now : null},
    trained_revision=revision,version=${version} WHERE id=${id}`)
  await tx.execute(sql`DELETE FROM reco_catalog WHERE project=${id}`)
  if (available) {
    const checksum = hash('ml1m-catalog', version, snapshot.payload)
    await tx.execute(sql`INSERT INTO reco_catalog(project,version,payload,checksum)
      VALUES(${id},${version},${Buffer.from(snapshot.payload)},${checksum})`)
    // Array.fromAsync awaits one batch at a time on the same transaction connection.
    await Array.fromAsync(modelBatches(snapshot.records), async (batch) => {
      const values = batch.map(
        ({ source, payload }) =>
          sql`(${id},${Buffer.from(source)},${Buffer.from(payload)},${hash('ml1m-row', version, source, payload)})`,
      )
      await tx.execute(
        sql`INSERT INTO reco_model(project,source,payload,checksum) VALUES ${sql.join(values, sql`, `)}`,
      )
    })
  }
  return { modelVersion: available ? `v${version}` : null }
}

// Bound both placeholder count and packet size for dense transition matrices.
function* modelBatches(rows: ReturnType<typeof fit>['records']) {
  let batch: typeof rows = []
  let bytes = 0
  for (const row of rows) {
    const size = Buffer.byteLength(row.payload)
    if (batch.length && (batch.length === 100 || bytes + size > 1024 * 1024)) {
      yield batch
      batch = []
      bytes = 0
    }
    bytes += size
    batch.push(row)
  }
  if (batch.length) yield batch
}

export function ids(items: string[]) {
  return sql.join(
    [...new Set(items)].map((item) => sql`${Buffer.from(item)}`),
    sql`, `,
  )
}

async function activeCatalog({ tx, id, hash, engine, cache, pg }: Project, version: number) {
  const payload = pg ? sql`convert_from(payload, 'UTF8')` : sql`payload`
  const [catalog] = await tx.execute(
    sql`SELECT ${payload} AS payload,checksum FROM reco_catalog WHERE project=${id} AND version=${version}`,
    'objects',
  )
  if (!catalog) throw new ApiError('unavailable')
  return cache.read(engine, hash, version, {
    payload: pg ? text(catalog['payload']) : utf8(catalog['payload']),
    checksum: text(catalog['checksum']),
  })
}

async function ranked(
  { tx, id, engine, hash, pg }: Project,
  version: number,
  verified: ReturnType<CatalogCache['read']>,
  history: string[],
  { userHash, limit, cutoff }: { userHash: string; limit: number; cutoff: number },
) {
  const excluded = await tx.execute(
    sql`SELECT item FROM reco_events WHERE project=${id} AND viewer=${userHash} AND watched>${cutoff}
    UNION SELECT id FROM reco_items WHERE project=${id} AND blocked=1`,
    'objects',
  )
  const payload = pg ? sql`encode(payload, 'base64')` : sql`payload`
  const rows = await tx.execute(
    sql`SELECT source,${payload} AS payload,checksum FROM reco_model WHERE project=${id} AND source IN (${ids(history)})`,
    'objects',
  )
  return rankModel(engine, hash, {
    version,
    history,
    limit,
    excluded: excluded.map((row) => utf8(row['item'])),
    verified,
    records: rows.map((row) => ({
      source: utf8(row['source']),
      payload: storedPayload(pg ? Buffer.from(text(row['payload']), 'base64') : row['payload']),
      checksum: text(row['checksum']),
    })),
  })
}

export async function recommend(
  project: Project,
  userHash: string,
  limit: number,
  now: number,
  model: ReturnType<typeof modelState>,
): Promise<Recommendation> {
  const { tx, id, engine } = project
  const cutoff = now - RETENTION
  if (!model.modelVersion) project.cache.clear()
  const verified = model.modelVersion ? await activeCatalog(project, model.version) : null
  const recent = verified
    ? await tx.execute(
        sql`SELECT item FROM reco_events
    WHERE project=${id} AND viewer=${userHash} AND watched>${cutoff} ORDER BY watched DESC,event_id DESC LIMIT ${verified.historyLimit}`,
        'objects',
      )
    : []
  const history = recent.map((row) => utf8(row['item'])).toReversed()
  const eligible = sql`project=${id} AND blocked=0 AND NOT EXISTS(SELECT 1 FROM reco_events
    WHERE project=${id} AND viewer=${userHash} AND item=reco_items.id AND watched>${cutoff})`
  async function fallback(order: 'seed' | 'popular') {
    const column = sql.identifier(order)
    const sort = order === 'popular' ? sql`popular DESC,tie,id` : column
    const rows = await tx.execute(
      sql`SELECT id FROM reco_items WHERE ${eligible}
      AND ${column} IS NOT NULL ORDER BY ${sort} LIMIT ${limit}`,
      'objects',
    )
    return rows.map((row) => utf8(row['id']))
  }
  const result =
    verified && history.length
      ? await ranked(project, model.version, verified, history, { userHash, limit, cutoff })
      : rankFallback(engine, limit, await fallback('popular'), await fallback('seed'))
  const { items } = result
  if (items.length > limit || new Set(items).size !== items.length)
    throw new ApiError('unavailable')
  if (items.length) {
    const valid = await tx.execute(
      sql`SELECT id FROM reco_items WHERE ${eligible} AND id IN (${ids(items)})`,
      'objects',
    )
    if (valid.length !== items.length) throw new ApiError('unavailable')
  }
  return { ...result, modelVersion: history.length ? model.modelVersion : null }
}
