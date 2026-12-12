import { createHash } from 'node:crypto'
import { connect, integer, type Options, type Project } from './database.ts'
import { current, rank, refreshPopularity, train } from './model.ts'
import { ApiError, DAY, RETENTION, type Query, type Store, type WatchEvent } from './store.ts'

const CLOCK_SKEW = 5 * 60_000

function month(now: number) {
  return new Date(now).toISOString().slice(0, 7)
}

function charge({ sql, id, limits }: Project, kind: 'events' | 'recommendations', now: number) {
  const row = sql.get`INSERT INTO usage(project,month,events,recommendations)
     VALUES(${id},${month(now)},${Number(kind === 'events')},${Number(kind === 'recommendations')})
     ON CONFLICT(project,month) DO UPDATE SET
       events=events+excluded.events, recommendations=recommendations+excluded.recommendations
     RETURNING events,recommendations`
  const cap = limits[kind]
  if (cap !== undefined && integer(row?.[kind]) > cap) {
    const date = new Date(now)
    const reset = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
    throw new ApiError('quota_exceeded', new Date(reset).toISOString())
  }
}

function itemCount({ sql, id }: Project) {
  return integer(sql.get`SELECT count(*) AS n FROM items WHERE project=${id}`?.['n'])
}

function register(project: Project, item: string) {
  const { sql, id, limits } = project
  const known = sql.get`SELECT blocked FROM items WHERE project=${id} AND id=${item}`
  if (known?.['blocked']) throw new ApiError('item_blocked')
  if (known) return
  if (limits.items !== undefined && itemCount(project) >= limits.items)
    throw new ApiError('quota_exceeded')
  const tie = createHash('sha256').update(item).digest('hex')
  sql.run`INSERT INTO items(project,id,tie) VALUES(${id},${item},${tie})`
}

function activeUser({ sql, id, hash }: Project, userId: string, now: number) {
  const user = hash('user', userId)
  if (sql.get`SELECT 1 FROM deletions WHERE project=${id} AND user=${user} AND expires>${now}`) {
    throw new ApiError('user_deleted')
  }
  return user
}

function changed({ sql, id }: Project) {
  sql.run`UPDATE projects SET revision=revision+1 WHERE id=${id}`
}

function track(project: Project, event: WatchEvent, now: number) {
  const { sql, id, hash } = project
  const { eventId, itemId, watchedAt } = event
  const user = activeUser(project, event.userId, now)
  const key = hash('event', eventId)
  const fingerprint = hash('payload', user, itemId, watchedAt)
  const cutoff = now - RETENTION
  const previous = sql.get`SELECT fingerprint FROM events
    WHERE project=${id} AND key=${key} AND received>${cutoff}`
  if (previous) {
    if (previous['fingerprint'] !== fingerprint) throw new ApiError('idempotency_conflict')
    return { duplicate: true }
  }
  if (watchedAt <= cutoff || watchedAt > now + CLOCK_SKEW) throw new ApiError('invalid_timestamp')

  charge(project, 'events', now)
  register(project, itemId)
  sql.run`DELETE FROM events WHERE project=${id} AND key=${key} AND received<=${cutoff}`
  sql.run`INSERT INTO events(project,key,fingerprint,received,event,user,item,watched)
    VALUES(${id},${key},${fingerprint},${now},${eventId},${user},${itemId},${Math.min(now, watchedAt)})`
  changed(project)
  return { duplicate: false }
}

function recommend(project: Project, query: Query, now: number) {
  const { sql, id, hash } = project
  const user = activeUser(project, query.userId, now)
  const key = query.key === undefined ? null : hash('request', query.key)
  const receipt =
    key &&
    sql.get`SELECT user,requested FROM receipts
    WHERE project=${id} AND key=${key} AND received>${now - DAY}`
  if (receipt) {
    if (receipt['user'] !== user || receipt['requested'] !== query.limit)
      throw new ApiError('idempotency_conflict')
  } else {
    charge(project, 'recommendations', now)
    if (key)
      sql.run`INSERT OR REPLACE INTO receipts(project,key,user,requested,received)
      VALUES(${id},${key},${user},${query.limit},${now})`
  }
  return rank(project, user, query.limit, now)
}

function seed(project: Project, items: string[]) {
  const { sql, id } = project
  sql.run`UPDATE items SET seed=NULL WHERE project=${id} AND seed IS NOT NULL`
  for (const [index, item] of items.entries()) {
    register(project, item)
    sql.run`UPDATE items SET seed=${index} WHERE project=${id} AND id=${item}`
  }
}

function block(project: Project, item: string) {
  const { sql, id } = project
  if (sql.get`SELECT 1 FROM items WHERE project=${id} AND id=${item} AND blocked=1`) return
  register(project, item)
  sql.run`UPDATE items SET blocked=1,seed=NULL,popular=NULL WHERE project=${id} AND id=${item}`
  changed(project)
}

function deleteUser({ sql, id, hash }: Project, userId: string, now: number) {
  const user = hash('user', userId)
  sql.run`INSERT OR REPLACE INTO deletions(project,user,expires)
    VALUES(${id},${user},${now + RETENTION + CLOCK_SKEW})`
  sql.run`DELETE FROM events WHERE project=${id} AND user=${user}`
  sql.run`DELETE FROM receipts WHERE project=${id} AND user=${user}`
  sql.run`DELETE FROM model WHERE project=${id}`
  sql.run`UPDATE items SET popular=NULL WHERE project=${id} AND popular IS NOT NULL`
  sql.run`UPDATE projects SET revision=revision+1,trained_at=NULL,trained_revision=NULL WHERE id=${id}`
}

function cleanup(project: Project, now: number) {
  const { sql, id } = project
  const cutoff = now - RETENTION
  sql.run`DELETE FROM receipts WHERE project=${id} AND received<=${now - DAY}`
  sql.run`DELETE FROM deletions WHERE project=${id} AND expires<=${now}`
  const expired = sql.run`DELETE FROM events WHERE project=${id} AND received<=${cutoff}`
  // Late arrivals keep only a receipt until their retry window ends.
  const late = sql.run`UPDATE events SET event=NULL,user=NULL,item=NULL,watched=NULL
    WHERE project=${id} AND watched<=${cutoff}`
  if (expired.changes || late.changes) changed(project)
}

function status(project: Project, now: number) {
  const { sql, id } = project
  const { modelVersion, trainedAt, personalized } = current(project, now)
  const counts = sql.get`SELECT events,recommendations FROM usage WHERE project=${id} AND month=${month(now)}`
  return {
    modelVersion,
    trainedAt,
    personalized,
    usage: {
      events: integer(counts?.['events'] ?? 0),
      recommendations: integer(counts?.['recommendations'] ?? 0),
      items: itemCount(project),
    },
  }
}

// One connection per project. A successful response always follows COMMIT.
// The caller schedules maintain() hourly, outside the recommendation path.
export function openSqlite(options: Options) {
  const project = connect(options)
  const { write } = project
  const store = {
    track: (event, now) => write(() => track(project, event, now)),
    recommend: (query, now) => write(() => recommend(project, query, now)),
    seed: (items) => {
      write(() => {
        seed(project, items)
      })
    },
    block: (item) => {
      write(() => {
        block(project, item)
      })
    },
    deleteUser: (user, now) => {
      write(() => {
        deleteUser(project, user, now)
      })
    },
    train: (now) => train(project, now),
    disableModel: () => {
      const { sql, id } = project
      write(() => {
        sql.run`UPDATE projects SET revision=revision+1, personalized=0, trained_at=NULL, trained_revision=NULL WHERE id=${id}`
        sql.run`DELETE FROM model WHERE project=${id}`
      })
    },
    status: (now) => status(project, now),
  } satisfies Store
  return {
    ...store,
    close: project.close,
    maintain(now: number) {
      write(() => {
        cleanup(project, now)
      })
      if (current(project, now).due) train(project, now, true)
      else
        write(() => {
          refreshPopularity(project, now)
        })
    },
  }
}
