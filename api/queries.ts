import { and, count, desc, eq, gt, isNotNull, lte, sql } from 'drizzle-orm'
import type { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

// Query mappings for the existing STRICT tables. database.ts owns the on-disk format.
const projects = sqliteTable('projects', {
  id: text().primaryKey(),
  revision: integer().notNull(),
  personalized: integer().notNull(),
  trainedRevision: integer('trained_revision'),
  trainedAt: integer('trained_at'),
  version: integer().notNull(),
})

const items = sqliteTable('items', {
  project: text().notNull(),
  id: text().notNull(),
  tie: text().notNull(),
  blocked: integer().notNull().default(0),
  seed: integer(),
  popular: integer(),
})

const events = sqliteTable('events', {
  project: text().notNull(),
  key: text().notNull(),
  fingerprint: text().notNull(),
  received: integer().notNull(),
  event: text(),
  user: text(),
  item: text(),
  // Preserve the existing timestamp column and its indexes across upgrades.
  occurredAt: integer('watched'),
})

const usage = sqliteTable('usage', {
  project: text().notNull(),
  month: text().notNull(),
  events: integer().notNull(),
  recommendations: integer().notNull(),
})

const deletions = sqliteTable('deletions', {
  project: text().notNull(),
  user: text().notNull(),
  expires: integer().notNull(),
})

const receipts = sqliteTable('receipts', {
  project: text().notNull(),
  key: text().notNull(),
  user: text().notNull(),
  requested: integer().notNull(),
  received: integer().notNull(),
})

const catalog = sqliteTable('model_catalog', {
  project: text().notNull(),
  version: integer().notNull(),
  payload: text().notNull(),
  checksum: text().notNull(),
})

const model = sqliteTable('model', {
  project: text().notNull(),
  source: text().notNull(),
  version: integer().notNull(),
  payload: text().notNull(),
  checksum: text().notNull(),
})

const param = sql.placeholder

// Prepare once per connection. Bind the authenticated project here, never at the call site.
export function prepare(db: NodeSQLiteDatabase, id: string) {
  const project = eq(projects.id, id)
  const item = and(eq(items.project, id), eq(items.id, param('item')))
  const event = and(eq(events.project, id), eq(events.key, param('key')))
  const month = and(eq(usage.project, id), eq(usage.month, param('month')))
  const counts = { events: usage.events, recommendations: usage.recommendations }
  const unseen = sql`NOT EXISTS(SELECT 1 FROM events
    WHERE project=${id} AND user=${param('user')} AND item=items.id AND watched>${param('cutoff')})`
  const fallback = (order: 'popular' | 'seed') =>
    db
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.project, id), eq(items.blocked, 0), isNotNull(items[order]), unseen))
      .orderBy(items[order])
      .limit(param('limit'))
      .prepare()

  return {
    charge: db
      .insert(usage)
      .values({
        project: id,
        month: param('month'),
        events: param('events'),
        recommendations: param('recommendations'),
      })
      .onConflictDoUpdate({
        target: [usage.project, usage.month],
        set: {
          events: sql`events + excluded.events`,
          recommendations: sql`recommendations + excluded.recommendations`,
        },
      })
      .returning(counts)
      .prepare(),
    counts: db.select(counts).from(usage).where(month).prepare(),
    itemCount: db.select({ n: count() }).from(items).where(eq(items.project, id)).prepare(),
    known: db.select({ blocked: items.blocked }).from(items).where(item).prepare(),
    register: db
      .insert(items)
      .values({ project: id, id: param('item'), tie: param('tie') })
      .prepare(),
    seed: db
      .update(items)
      .set({ seed: param('index') })
      .where(item)
      .prepare(),
    deleted: db
      .select({ expires: deletions.expires })
      .from(deletions)
      .where(
        and(
          eq(deletions.project, id),
          eq(deletions.user, param('user')),
          gt(deletions.expires, param('now')),
        ),
      )
      .prepare(),
    previous: db
      .select({ fingerprint: events.fingerprint })
      .from(events)
      .where(and(event, gt(events.received, param('cutoff'))))
      .prepare(),
    expire: db
      .delete(events)
      .where(and(event, lte(events.received, param('cutoff'))))
      .prepare(),
    track: db
      .insert(events)
      .values({
        project: id,
        key: param('key'),
        fingerprint: param('fingerprint'),
        received: param('now'),
        event: param('eventId'),
        user: param('user'),
        item: param('item'),
        occurredAt: param('occurredAt'),
      })
      .prepare(),
    changed: db
      .update(projects)
      .set({ revision: sql`revision+1` })
      .where(project)
      .prepare(),
    receipt: db
      .select({ user: receipts.user, requested: receipts.requested })
      .from(receipts)
      .where(
        and(
          eq(receipts.project, id),
          eq(receipts.key, param('key')),
          gt(receipts.received, param('cutoff')),
        ),
      )
      .prepare(),
    record: db
      .insert(receipts)
      .values({
        project: id,
        key: param('key'),
        user: param('user'),
        requested: param('limit'),
        received: param('now'),
      })
      .onConflictDoUpdate({
        target: [receipts.project, receipts.key],
        set: {
          user: sql`excluded.user`,
          requested: sql`excluded.requested`,
          received: sql`excluded.received`,
        },
      })
      .prepare(),
    current: db
      .select({
        revision: projects.revision,
        personalized: projects.personalized,
        trainedRevision: projects.trainedRevision,
        trainedAt: projects.trainedAt,
        version: projects.version,
      })
      .from(projects)
      .where(project)
      .prepare(),
    catalog: db
      .select({ payload: catalog.payload, checksum: catalog.checksum })
      .from(catalog)
      .where(and(eq(catalog.project, id), eq(catalog.version, param('version'))))
      .prepare(),
    publishCatalog: db
      .insert(catalog)
      .values({
        project: id,
        version: param('version'),
        payload: param('payload'),
        checksum: param('checksum'),
      })
      .prepare(),
    publish: db
      .insert(model)
      .values({
        project: id,
        version: param('version'),
        source: param('source'),
        payload: param('payload'),
        checksum: param('checksum'),
      })
      .prepare(),
    history: db
      .select({ item: events.item })
      .from(events)
      .where(
        and(
          eq(events.project, id),
          eq(events.user, param('user')),
          gt(events.occurredAt, param('cutoff')),
        ),
      )
      .orderBy(desc(events.occurredAt), desc(events.event))
      .limit(param('limit'))
      .prepare(),
    excluded: db
      .select({ id: events.item })
      .from(events)
      .where(
        and(
          eq(events.project, id),
          eq(events.user, param('user')),
          gt(events.occurredAt, param('cutoff')),
        ),
      )
      .union(
        db
          .select({ id: items.id })
          .from(items)
          .where(and(eq(items.project, id), sql`${items.blocked}=1`)),
      )
      .prepare(),
    relations: db
      .select({
        source: model.source,
        payload: sql<string | Uint8Array>`${model.payload}`,
        checksum: model.checksum,
      })
      .from(model)
      .where(
        and(
          eq(model.project, id),
          eq(model.version, param('version')),
          sql`source IN (SELECT value FROM json_each(${param('history')}))`,
        ),
      )
      .prepare(),
    ineligible: db
      .select({ value: sql<string>`value` })
      .from(sql`json_each(${param('items')})`)
      .where(sql`NOT EXISTS(SELECT 1 FROM items WHERE project=${id} AND id=value AND blocked=0)
        OR EXISTS(SELECT 1 FROM events WHERE project=${id} AND user=${param('user')} AND item=value AND watched>${param('cutoff')})`)
      .prepare(),
    popular: fallback('popular'),
    seedList: fallback('seed'),
  }
}
