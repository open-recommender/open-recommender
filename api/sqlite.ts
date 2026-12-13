import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { connect, immediate, integer, type Options, type Project } from './database.ts'
import { current, rank, refreshPopularity, train } from './model.ts'
import { ApiError, DAY, RETENTION, type Query, type Store, type WatchEvent } from './store.ts'

const CLOCK_SKEW = 5 * 60_000

function month(now: number) {
  return new Date(now).toISOString().slice(0, 7)
}

function charge({ queries, limits }: Project, kind: 'events' | 'recommendations', now: number) {
  const row = queries.charge.get({
    month: month(now),
    events: Number(kind === 'events'),
    recommendations: Number(kind === 'recommendations'),
  })
  const cap = limits[kind]
  if (cap !== undefined && integer(row[kind]) > cap) {
    const date = new Date(now)
    const reset = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
    throw new ApiError('quota_exceeded', new Date(reset).toISOString())
  }
}

function itemCount({ queries }: Project) {
  return integer(queries.itemCount.get()?.n)
}

function register(project: Project, item: string) {
  const { queries, limits } = project
  const known = queries.known.get({ item })
  if (known?.blocked) throw new ApiError('item_blocked')
  if (known) return
  if (limits.items !== undefined && itemCount(project) >= limits.items)
    throw new ApiError('quota_exceeded')
  const tie = createHash('sha256').update(item).digest('hex')
  queries.register.run({ item, tie })
}

function activeUser({ queries, hash }: Project, userId: string, now: number) {
  const user = hash('user', userId)
  if (queries.deleted.get({ user, now })) throw new ApiError('user_deleted')
  return user
}

function track(project: Project, event: WatchEvent, now: number) {
  const { queries, hash } = project
  const { eventId, itemId, watchedAt } = event
  const user = activeUser(project, event.userId, now)
  const key = hash('event', eventId)
  const fingerprint = hash('payload', user, itemId, watchedAt)
  const cutoff = now - RETENTION
  const previous = queries.previous.get({ key, cutoff })
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new ApiError('idempotency_conflict')
    return { duplicate: true }
  }
  if (watchedAt <= cutoff || watchedAt > now + CLOCK_SKEW) throw new ApiError('invalid_timestamp')

  // A monthly reset only helps after the item passes the catalog rules.
  register(project, itemId)
  charge(project, 'events', now)
  queries.expire.run({ key, cutoff })
  queries.track.run({
    key,
    fingerprint,
    now,
    eventId,
    user,
    item: itemId,
    watched: Math.min(now, watchedAt),
  })
  queries.changed.run()
  return { duplicate: false }
}

function recommend(project: Project, query: Query, now: number) {
  const { queries, hash } = project
  const user = activeUser(project, query.userId, now)
  const key = query.key === undefined ? null : hash('request', query.key)
  const receipt = key && queries.receipt.get({ key, cutoff: now - DAY })
  if (receipt) {
    if (receipt.user !== user || receipt.requested !== query.limit)
      throw new ApiError('idempotency_conflict')
  } else {
    charge(project, 'recommendations', now)
    if (key) queries.record.run({ key, user, limit: query.limit, now })
  }
  return rank(project, user, query.limit, now)
}

function seed(project: Project, items: string[]) {
  const { db, id } = project
  db.run(sql`UPDATE items SET seed=NULL WHERE project=${id} AND seed IS NOT NULL`)
  for (const [index, item] of items.entries()) {
    register(project, item)
    project.queries.seed.run({ item, index })
  }
}

function block(project: Project, item: string) {
  const { db, id } = project
  if (project.queries.known.get({ item })?.blocked) return
  register(project, item)
  db.run(sql`UPDATE items SET blocked=1,seed=NULL,popular=NULL WHERE project=${id} AND id=${item}`)
  project.queries.changed.run()
}

function deleteUser({ db, id, hash }: Project, userId: string, now: number) {
  const user = hash('user', userId)
  db.run(sql`INSERT OR REPLACE INTO deletions(project,user,expires)
    VALUES(${id},${user},${now + RETENTION + CLOCK_SKEW})`)
  db.run(sql`DELETE FROM events WHERE project=${id} AND user=${user}`)
  db.run(sql`DELETE FROM receipts WHERE project=${id} AND user=${user}`)
  db.run(sql`DELETE FROM model_catalog WHERE project=${id}`)
  db.run(sql`UPDATE items SET popular=NULL WHERE project=${id} AND popular IS NOT NULL`)
  db.run(
    sql`UPDATE projects SET revision=revision+1,trained_at=NULL,trained_revision=NULL WHERE id=${id}`,
  )
}

function cleanup(project: Project, now: number) {
  const { db, id } = project
  const cutoff = now - RETENTION
  db.run(sql`DELETE FROM receipts WHERE project=${id} AND received<=${now - DAY}`)
  db.run(sql`DELETE FROM deletions WHERE project=${id} AND expires<=${now}`)
  // Only a watch leaving the training set changes the model input.
  db.run(sql`UPDATE projects SET revision=revision+1 WHERE id=${id}
    AND EXISTS(SELECT 1 FROM events WHERE project=${id} AND watched<=${cutoff})`)
  db.run(sql`DELETE FROM events WHERE project=${id} AND received<=${cutoff}`)
  // Late arrivals keep only a receipt until their retry window ends.
  db.run(sql`UPDATE events SET event=NULL,user=NULL,item=NULL,watched=NULL
    WHERE project=${id} AND watched<=${cutoff}`)
}

function status(project: Project, now: number) {
  const { modelVersion, trainedAt, personalized } = current(project, now)
  const counts = project.queries.counts.get({ month: month(now) })
  return {
    modelVersion,
    trainedAt,
    personalized,
    usage: {
      events: integer(counts?.events ?? 0),
      recommendations: integer(counts?.recommendations ?? 0),
      items: itemCount(project),
    },
  }
}

// One connection per project. A successful response always follows COMMIT.
// The caller schedules maintain() hourly, outside the recommendation path.
export function openSqlite(options: Options) {
  const project = connect(options)
  const { db, id } = project
  const store = {
    track: (event, now) => db.transaction(() => track(project, event, now), immediate),
    recommend: (query, now) => db.transaction(() => recommend(project, query, now), immediate),
    seed: (items) => {
      db.transaction(() => {
        seed(project, items)
      }, immediate)
    },
    block: (item) => {
      db.transaction(() => {
        block(project, item)
      }, immediate)
    },
    deleteUser: (user, now) => {
      db.transaction(() => {
        deleteUser(project, user, now)
      }, immediate)
    },
    train: (now) => train(project, now),
    disableModel: () => {
      db.transaction(() => {
        db.run(
          sql`UPDATE projects SET revision=revision+1, personalized=0, trained_at=NULL, trained_revision=NULL WHERE id=${id}`,
        )
        db.run(sql`DELETE FROM model_catalog WHERE project=${id}`)
      }, immediate)
    },
    status: (now) => status(project, now),
  } satisfies Store
  return {
    ...store,
    close: project.close,
    maintain(now: number) {
      db.transaction(() => {
        cleanup(project, now)
      }, immediate)
      if (current(project, now).due) train(project, now, true)
      else
        db.transaction(() => {
          refreshPopularity(project, now)
        }, immediate)
    },
  }
}
