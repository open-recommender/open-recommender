import { statfs } from 'node:fs/promises'
import {
  checkQuota,
  CLOCK_SKEW,
  digest,
  duplicate,
  integer,
  month,
  eventIdentity,
} from './policy.ts'
import { sql } from 'drizzle-orm'
import { connect, immediate, type Options, type Project } from './database.ts'
import { current, rank, refreshPopularity, train } from './model.ts'
import {
  ApiError,
  DAY,
  RETENTION,
  type Query,
  type Recommendation,
  type Store,
  type InteractionEvent,
} from './store.ts'

function charge({ queries, limits }: Project, kind: 'events' | 'recommendations', now: number) {
  const row = queries.charge.get({
    month: month(now),
    events: Number(kind === 'events'),
    recommendations: Number(kind === 'recommendations'),
  })
  checkQuota(integer(row[kind]), limits[kind], now)
}

function itemCount({ queries }: Project) {
  return integer(queries.itemCount.get()?.n)
}

function register(project: Project, item: string) {
  const known = project.queries.known.get({ item })
  if (known?.blocked) throw new ApiError('item_blocked')
  if (!known) insertItem(project, item)
}

function insertItem(project: Project, item: string) {
  const { queries, limits } = project
  if (limits.items !== undefined && itemCount(project) >= limits.items)
    throw new ApiError('quota_exceeded')
  queries.register.run({ item, tie: digest(item) })
}

function track(project: Project, event: InteractionEvent, now: number) {
  const { queries, hash } = project
  const { eventId, itemId, occurredAt } = event
  const { key, user, fingerprint } = eventIdentity(hash, event)
  if (queries.deleted.get({ user, now })) throw new ApiError('user_deleted')
  const cutoff = now - RETENTION
  const previous = queries.previous.get({ key, cutoff })
  if (duplicate(previous?.fingerprint, fingerprint, occurredAt, now)) return { duplicate: true }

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
    occurredAt: Math.min(now, occurredAt),
  })
  queries.changed.run()
  return { duplicate: false }
}

function recommend(project: Project, query: Query, now: number) {
  const { queries, hash } = project
  const user = hash('user', query.userId)
  if (queries.deleted.get({ user, now })) throw new ApiError('user_deleted')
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
  const known = project.queries.known.get({ item })
  if (known?.blocked) return
  if (!known) insertItem(project, item)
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
  // Only an interaction leaving the training set changes the model input.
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
  return createStore(connect(options))
}

function createStore(project: Project) {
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
      project.cache.clear()
      db.transaction(() => {
        deleteUser(project, user, now)
      }, immediate)
    },
    train: (now) => train(project, now),
    disableModel: () => {
      project.cache.clear()
      db.transaction(() => {
        db.run(
          sql`UPDATE projects SET revision=revision+1, personalized=0, trained_at=NULL, trained_revision=NULL WHERE id=${id}`,
        )
        db.run(sql`DELETE FROM model_catalog WHERE project=${id}`)
      }, immediate)
    },
    status: (now) => db.transaction(() => status(project, now)),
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

// Share one durable commit across requests already arriving in the same event loop turn.
export function openHttpSqlite(options: Options) {
  const project = connect(options)
  const store = createStore(project)
  const { db } = project
  const pending: { query: Query; now: number; reply: PromiseWithResolvers<Recommendation> }[] = []
  let scheduled: NodeJS.Immediate | undefined

  function flush() {
    clearImmediate(scheduled)
    scheduled = undefined
    const batch = pending.splice(0)
    if (!batch.length) return
    try {
      const replies = db.transaction(
        () =>
          batch.map(({ query, now, reply }) => {
            if (batch.length > 1) db.$client.exec('SAVEPOINT recommendation')
            try {
              const result = recommend(project, query, now)
              if (batch.length > 1) db.$client.exec('RELEASE recommendation')
              return () => {
                reply.resolve(result)
              }
            } catch (error) {
              if (batch.length === 1 || !(error instanceof ApiError)) throw error
              db.$client.exec('ROLLBACK TO recommendation; RELEASE recommendation')
              return () => {
                reply.reject(error)
              }
            }
          }),
        immediate,
      )
      for (const send of replies) send()
    } catch (error) {
      for (const { reply } of batch) reply.reject(error)
    }
  }

  return {
    ...store,
    async ready() {
      // Reads can succeed even after the filesystem stops accepting WAL writes.
      if (options.path !== ':memory:' && (await statfs(options.path)).bavail <= 0) return false
      return db.get(sql`SELECT 1 FROM projects WHERE id=${project.id}`) !== undefined
    },
    recommend(query: Query, now: number) {
      const reply = Promise.withResolvers<Recommendation>()
      pending.push({ query, now, reply })
      if (pending.length === 16) flush()
      else scheduled ??= setImmediate(flush)
      return reply.promise
    },
    close: () => {
      flush()
      store.close()
    },
  }
}
