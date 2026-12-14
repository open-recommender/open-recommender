import { sql } from 'drizzle-orm'
import { immediate, type Project } from './database.ts'
import { text } from './policy.ts'
import { fit, trainingSet, rankModel, modelState, WEEK } from './ranking.ts'
import { ApiError, RETENTION, type Recommendation } from './store.ts'

export function current({ queries }: Project, now: number) {
  return modelState(queries.current.get(), now)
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

function* interactions({ db, id }: Project, now: number) {
  // Stream the training set without materializing every event in memory.
  const events = db.$client
    .prepare(`
    SELECT user, item FROM events e JOIN items i ON e.project=i.project AND e.item=i.id
    WHERE e.project=? AND e.watched>? AND i.blocked=0
    ORDER BY user, watched, event`)
    .iterate(id, now - RETENTION)
  for (const event of events) {
    yield { userId: text(event['user']), item: text(event['item']) }
  }
}

export function train(project: Project, now: number, scheduled = false) {
  const { db, id, engine, hash, queries } = project
  const state = current(project, now)
  if (scheduled && !state.due) return { modelVersion: state.modelVersion }
  const data = trainingSet(interactions(project, now))
  const { catalog } = data
  const snapshot = fit(engine, data)
  const version = state.version + 1
  const trainedAt = catalog.size ? now : null
  // Train without a write lock. Compare both counters before replacing the entire snapshot.
  return db.transaction(() => {
    const update =
      db.run(sql`UPDATE projects SET personalized=1, trained_at=${trainedAt}, trained_revision=revision, version=${version}
      WHERE id=${id} AND revision=${state.revision} AND version=${state.version}`)
    project.cache.clear()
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

export function rank(project: Project, user: string, limit: number, now: number): Recommendation {
  const { queries, engine } = project
  const cutoff = now - RETENTION
  const state = current(project, now)
  if (!state.modelVersion) project.cache.clear()
  const verified = state.modelVersion
    ? project.cache.read(
        engine,
        project.hash,
        state.version,
        queries.catalog.get({ version: state.version }),
      )
    : null
  const history = verified
    ? queries.history
        .all({ user, cutoff })
        .map((row) => text(row.item))
        .toReversed()
    : []
  const result =
    verified && history.length
      ? rankModel(engine, project.hash, {
          version: state.version,
          history,
          limit,
          excluded: queries.excluded.all({ user, cutoff }).map((row) => text(row.id)),
          verified,
          records: queries.relations.all({
            version: state.version,
            history: JSON.stringify(history),
          }),
        })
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
