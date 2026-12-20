import { CatalogCache } from './ranking.ts'
import { sql } from 'drizzle-orm'
import type { Engine } from '../runtime/engine.ts'
import { connectNetwork } from './network-db.ts'
import {
  ids,
  utf8,
  number,
  publish,
  recommend,
  refresh,
  state,
  trainSnapshot,
  type Project,
} from './network-model.ts'
import {
  checkQuota,
  CLOCK_SKEW,
  digest,
  duplicate,
  month,
  text,
  validateOptions,
  eventIdentity,
} from './policy.ts'
import { ApiError, DAY, RETENTION, type Limits, type Store } from './store.ts'

type State = Awaited<ReturnType<typeof state>>

async function counts({ tx, id }: Project, period: string) {
  const [row] = await tx.execute(
    sql`SELECT events,recommendations FROM reco_usage
    WHERE project=${id} AND period=${period}`,
    'objects',
  )
  return row && { events: number(row['events']), recommendations: number(row['recommendations']) }
}

async function charge(
  project: Project,
  kind: 'events' | 'recommendations',
  now: number,
  limit: number | undefined,
) {
  const { tx, id } = project
  const period = month(now)
  const usage = await counts(project, period)
  checkQuota((usage?.[kind] ?? 0) + 1, limit, now)
  if (!usage) {
    await tx.execute(sql`INSERT INTO reco_usage(project,period,events,recommendations)
      VALUES(${id},${period},${Number(kind === 'events')},${Number(kind === 'recommendations')})`)
  } else {
    const column = sql.identifier(kind)
    await tx.execute(
      sql`UPDATE reco_usage SET ${column}=${column}+1 WHERE project=${id} AND period=${period}`,
    )
  }
}

async function itemCount({ tx, id }: Project) {
  const [count] = await tx.execute(
    sql`SELECT COUNT(*) AS n FROM reco_items WHERE project=${id}`,
    'objects',
  )
  return number(count?.['n'])
}

async function register(project: Project, item: string, cap: number | undefined, block = false) {
  const { tx, id } = project
  const binary = Buffer.from(item)
  const [known] = await tx.execute(
    sql`SELECT blocked FROM reco_items WHERE project=${id} AND id=${binary}`,
    'objects',
  )
  if (known) {
    if (!number(known['blocked'])) return true
    if (block) return false
    throw new ApiError('item_blocked')
  }
  if (cap !== undefined && (await itemCount(project)) >= cap) throw new ApiError('quota_exceeded')
  await tx.execute(
    sql`INSERT INTO reco_items(project,id,tie) VALUES(${id},${binary},${digest(item)})`,
  )
  return true
}

async function seed(project: Project, items: string[], cap: number | undefined) {
  const { tx, id } = project
  await tx.execute(sql`UPDATE reco_items SET seed=NULL WHERE project=${id} AND seed IS NOT NULL`)
  if (!items.length) return
  const keys = ids(items)
  const rows = await tx.execute(
    sql`SELECT id,blocked FROM reco_items WHERE project=${id} AND id IN (${keys})`,
    'objects',
  )
  const known = new Map(rows.map((row) => [utf8(row['id']), number(row['blocked'])]))
  const remaining = cap === undefined ? Infinity : cap - (await itemCount(project))
  const fresh = []
  for (const item of items) {
    if (known.get(item)) throw new ApiError('item_blocked')
    if (known.has(item)) continue
    if (fresh.length >= remaining) throw new ApiError('quota_exceeded')
    fresh.push(sql`(${id},${Buffer.from(item)},${digest(item)})`)
  }
  if (fresh.length)
    await tx.execute(sql`INSERT INTO reco_items(project,id,tie) VALUES ${sql.join(fresh, sql`, `)}`)
  const positions = items.map((item, index) => sql`WHEN ${Buffer.from(item)} THEN ${index}+0`)
  await tx.execute(sql`UPDATE reco_items SET seed=CASE id ${sql.join(positions, sql` `)} END
    WHERE project=${id} AND id IN (${keys})`)
}

async function active({ tx, id }: Project, userHash: string, now: number) {
  const [deleted] = await tx.execute(
    sql`SELECT expires FROM reco_deletions
    WHERE project=${id} AND viewer=${userHash} AND expires>${now}`,
    'objects',
  )
  if (deleted) throw new ApiError('user_deleted')
}

async function cleanup({ tx, id }: Project, now: number) {
  const cutoff = now - RETENTION
  await tx.execute(sql`DELETE FROM reco_receipts WHERE project=${id} AND received<=${now - DAY}`)
  await tx.execute(sql`DELETE FROM reco_deletions WHERE project=${id} AND expires<=${now}`)
  await tx.execute(sql`UPDATE reco_projects SET revision=revision+1 WHERE id=${id}
    AND EXISTS(SELECT 1 FROM reco_events WHERE project=${id} AND watched<=${cutoff})`)
  await tx.execute(sql`DELETE FROM reco_events WHERE project=${id} AND received<=${cutoff}`)
  await tx.execute(sql`UPDATE reco_events SET event_id=NULL,viewer=NULL,item=NULL,watched=NULL
    WHERE project=${id} AND watched<=${cutoff}`)
}

interface Options {
  url: string
  engine: Engine
  projectId?: string
  limits?: Limits
}

export async function openNetwork({ url, engine, projectId = 'default', limits = {} }: Options) {
  validateOptions(projectId, limits)
  const { db, id, hash, close, pg } = await connectNetwork(url, projectId)

  const cache = new CatalogCache()
  // Writers exclude readers until the entire decision commits, including retry receipts.
  function locked<T>(
    now: number,
    run: (project: Project, current: State) => Promise<T>,
    lock: 'share' | 'update' = 'update',
  ) {
    // A client waiting for the lock must see the previous commit, even if the
    // database default uses a transaction-wide snapshot.
    return db.transaction(
      async (tx) => run({ tx, id, hash, engine, pg, cache }, await state(tx, id, now, lock)),
      { isolationLevel: 'read committed' },
    )
  }

  async function train(now: number, scheduled = false) {
    const before = await state(db, id, now)
    if (scheduled && !before.due) return { modelVersion: before.modelVersion }
    const snapshot = await trainSnapshot(db, id, engine, now)
    return locked(now, async (project, current) => {
      if (before.revision !== current.revision || before.version !== current.version)
        throw new ApiError('unavailable')
      cache.clear()
      const result = await publish(project, current.version + 1, now, snapshot)
      await refresh(project, now)
      return result
    })
  }

  const store = {
    track: (event, now) =>
      locked(now, async (project) => {
        const { tx } = project
        const { key, user, fingerprint } = eventIdentity(hash, event)
        await active(project, user, now)
        const [previous] = await tx.execute(
          sql`SELECT fingerprint FROM reco_events WHERE project=${id}
        AND event_key=${key} AND received>${now - RETENTION}`,
          'objects',
        )
        if (
          duplicate(previous && text(previous['fingerprint']), fingerprint, event.occurredAt, now)
        )
          return { duplicate: true }
        await register(project, event.itemId, limits.items)
        await charge(project, 'events', now, limits.events)
        await tx.execute(sql`DELETE FROM reco_events WHERE project=${id} AND event_key=${key}`)
        await tx.execute(sql`INSERT INTO reco_events(project,event_key,fingerprint,received,event_id,viewer,item,watched)
        VALUES(${id},${key},${fingerprint},${now},${Buffer.from(event.eventId)},${user},
          ${Buffer.from(event.itemId)},${Math.min(now, event.occurredAt)})`)
        await tx.execute(sql`UPDATE reco_projects SET revision=revision+1 WHERE id=${id}`)
        return { duplicate: false }
      }),
    recommend: (query, now) => {
      // PostgreSQL readers can overlap when no retry or quota decision depends on usage.
      if (pg && query.key === undefined && limits.recommendations === undefined) {
        return locked(
          now,
          async (project, current) => {
            const user = hash('user', query.userId)
            await active(project, user, now)
            const result = await recommend(project, user, query.limit, now, current)
            // Hold the usage row only for the final increment and commit.
            await project.tx
              .execute(sql`INSERT INTO reco_usage(project,period,events,recommendations)
            VALUES(${id},${month(now)},0,1)
            ON CONFLICT(project,period) DO UPDATE SET recommendations=reco_usage.recommendations+1`)
            return result
          },
          'share',
        )
      }
      return locked(now, async (project, current) => {
        const { tx } = project
        const userHash = hash('user', query.userId)
        await active(project, userHash, now)
        const key = query.key === undefined ? null : hash('request', query.key)
        const receipt =
          key &&
          (
            await tx.execute(
              sql`SELECT viewer,requested FROM reco_receipts
        WHERE project=${id} AND request_key=${key} AND received>${now - DAY}`,
              'objects',
            )
          )[0]
        if (receipt) {
          if (receipt['viewer'] !== userHash || number(receipt['requested']) !== query.limit)
            throw new ApiError('idempotency_conflict')
        } else {
          await charge(project, 'recommendations', now, limits.recommendations)
          if (key) {
            await tx.execute(
              sql`DELETE FROM reco_receipts WHERE project=${id} AND request_key=${key}`,
            )
            await tx.execute(sql`INSERT INTO reco_receipts(project,request_key,viewer,requested,received)
            VALUES(${id},${key},${userHash},${query.limit},${now})`)
          }
        }
        return recommend(project, userHash, query.limit, now, current)
      })
    },
    seed: (items, now) => locked(now, (project) => seed(project, items, limits.items)),
    block: (item, now) =>
      locked(now, async (project) => {
        if (!(await register(project, item, limits.items, true))) return
        await project.tx.execute(
          sql`UPDATE reco_items SET blocked=1,seed=NULL,popular=NULL WHERE project=${id} AND id=${Buffer.from(item)}`,
        )
        await project.tx.execute(sql`UPDATE reco_projects SET revision=revision+1 WHERE id=${id}`)
      }),
    deleteUser: (user, now) =>
      locked(now, async ({ tx }) => {
        const userHash = hash('user', user)
        await tx.execute(sql`DELETE FROM reco_deletions WHERE project=${id} AND viewer=${userHash}`)
        await tx.execute(sql`INSERT INTO reco_deletions(project,viewer,expires)
        VALUES(${id},${userHash},${now + RETENTION + CLOCK_SKEW})`)
        await tx.execute(sql`DELETE FROM reco_events WHERE project=${id} AND viewer=${userHash}`)
        await tx.execute(sql`DELETE FROM reco_receipts WHERE project=${id} AND viewer=${userHash}`)
        cache.clear()
        await tx.execute(sql`DELETE FROM reco_catalog WHERE project=${id}`)
        await tx.execute(
          sql`UPDATE reco_items SET popular=NULL WHERE project=${id} AND popular IS NOT NULL`,
        )
        await tx.execute(
          sql`UPDATE reco_projects SET revision=revision+1,trained_at=NULL,trained_revision=NULL WHERE id=${id}`,
        )
      }),
    train: (now) => train(now),
    disableModel: () =>
      locked(Date.now(), async ({ tx }) => {
        await tx.execute(
          sql`UPDATE reco_projects SET revision=revision+1,personalized=0,trained_at=NULL,trained_revision=NULL WHERE id=${id}`,
        )
        cache.clear()
        await tx.execute(sql`DELETE FROM reco_catalog WHERE project=${id}`)
      }),
    status: (now) =>
      locked(now, async (project, { modelVersion, trainedAt, personalized }) => {
        const usage = await counts(project, month(now))
        return {
          modelVersion,
          trainedAt,
          personalized,
          usage: {
            events: usage?.events ?? 0,
            recommendations: usage?.recommendations ?? 0,
            items: await itemCount(project),
          },
        }
      }),
  } satisfies Store
  return {
    ...store,
    async ready() {
      const rows = await db.execute(sql`SELECT 1 FROM reco_projects WHERE id=${id}`, 'objects')
      return rows.length === 1
    },
    close: async () => {
      await close()
      cache.clear()
    },
    async maintain(now: number) {
      const due = await locked(now, async (project) => {
        await cleanup(project, now)
        if ((await state(project.tx, id, now)).due) return true
        await refresh(project, now)
        return false
      })
      if (due) await train(now, true)
    },
  }
}
