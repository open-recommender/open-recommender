/// <reference lib="esnext.array" />
import { randomBytes } from 'node:crypto'
import { sql, type SQL } from 'drizzle-orm'
import { mysqlTable, varchar as mysqlText } from 'drizzle-orm/mysql-core'
import { drizzle as mysql } from 'drizzle-orm/mysql2'
import { drizzle as pgDrizzle } from 'drizzle-orm/node-postgres'
import { pgTable, varchar as pgText } from 'drizzle-orm/pg-core'
import { createPool } from 'mysql2/promise'
import { Pool } from 'pg'
import { digest, signWith } from './policy.ts'

// A Drizzle session shared by both dialects. Keep the driver's result format here.
export interface Session {
  execute(query: SQL): PromiseLike<unknown>
  execute<T extends Record<string, unknown> = Record<string, unknown>>(
    query: SQL,
    mode: 'objects',
  ): PromiseLike<T[]>
}

interface Database extends Session {
  transaction<T>(
    run: (tx: Session) => Promise<T>,
    config?: { isolationLevel: 'read committed' },
  ): Promise<T>
}

const pgProjects = pgTable('reco_projects', {
  id: pgText({ length: 64 }).primaryKey(),
  secret: pgText({ length: 64 }).notNull(),
})
const mysqlProjects = mysqlTable('reco_projects', {
  id: mysqlText({ length: 64 }).primaryKey(),
  secret: mysqlText({ length: 64 }).notNull(),
})

export function settings(value: string) {
  const url = URL.parse(value)
  if (
    !url ||
    !['postgres:', 'postgresql:', 'mysql:', 'mariadb:'].includes(url.protocol) ||
    !url.hostname ||
    !url.username ||
    url.hash ||
    !/^\/[^/]+$/u.test(url.pathname)
  )
    throw new Error('Expected a PostgreSQL, MySQL or MariaDB database URL')
  const postgres = url.protocol === 'postgres:' || url.protocol === 'postgresql:'
  const tls = shouldVerifyTls(url)
  return {
    postgres,
    options: {
      host: url.hostname.replace(/^\[|\]$/gu, ''),
      port: Number(url.port || (postgres ? 5432 : 3306)),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: decodeURIComponent(url.pathname.slice(1)),
      ...(tls ? { ssl: { rejectUnauthorized: true, verifyIdentity: true } } : {}),
    },
  }
}

// Use one schema per database. IDs are UTF-8 bytes, even with case-insensitive or
// space-padding server defaults. The same bytes break ties in SQLite.
async function migrate(db: Session, pg: boolean) {
  const identifier = pg ? sql`BYTEA` : sql`VARBINARY(128)`
  const payload = pg ? sql`BYTEA` : sql`LONGBLOB`
  const engine = pg ? sql.empty() : sql` ENGINE=InnoDB`
  if (pg) await db.execute(sql`SELECT pg_advisory_xact_lock(47384298122)`)
  await db.execute(sql`CREATE TABLE IF NOT EXISTS reco_schema(
    id INTEGER PRIMARY KEY, version INTEGER NOT NULL
  )${engine}`)
  const [version] = await db.execute<{ version: number }>(
    sql`SELECT version FROM reco_schema WHERE id=1`,
    'objects',
  )
  if (version) {
    if (version.version !== 1) throw new Error('Unsupported database version')
    return
  }
  const indexes = [
    ['reco_events', 'reco_history', 'project,viewer,watched,event_id'],
    ['reco_events', 'reco_exclusions', 'project,viewer,item,watched'],
    ['reco_events', 'reco_popularity', 'project,item,watched'],
    ['reco_events', 'reco_recent', 'project,watched'],
    ['reco_events', 'reco_expire', 'project,received'],
    ['reco_items', 'reco_seed', 'project,seed'],
    ['reco_items', 'reco_popular', 'project,popular'],
    ['reco_receipts', 'reco_retries', 'project,received'],
    ['reco_receipts', 'reco_forget', 'project,viewer'],
  ] as const
  function inline(table: string) {
    const parts = sql.empty()
    if (!pg)
      for (const [target, name, columns] of indexes) {
        if (target === table)
          parts.append(sql`, INDEX ${sql.identifier(name)} (${sql.raw(columns)})`)
      }
    return parts
  }
  await db.execute(sql`CREATE TABLE IF NOT EXISTS reco_projects(
    id VARCHAR(64) PRIMARY KEY, secret VARCHAR(64) NOT NULL,
    revision BIGINT NOT NULL DEFAULT 0, personalized INTEGER NOT NULL DEFAULT 0,
    trained_revision BIGINT, trained_at BIGINT, version BIGINT NOT NULL DEFAULT 0
  )${engine}`)
  await db.execute(sql`CREATE TABLE IF NOT EXISTS reco_items(
    project VARCHAR(64) NOT NULL, id ${identifier} NOT NULL, tie VARCHAR(64) NOT NULL,
    blocked INTEGER NOT NULL DEFAULT 0, seed INTEGER, popular INTEGER,
    PRIMARY KEY(project,id), FOREIGN KEY(project) REFERENCES reco_projects(id)
    ${inline('reco_items')}
  )${engine}`)
  await db.execute(sql`CREATE TABLE IF NOT EXISTS reco_events(
    project VARCHAR(64) NOT NULL, event_key VARCHAR(64) NOT NULL, fingerprint VARCHAR(64) NOT NULL,
    received BIGINT NOT NULL, event_id ${identifier}, viewer VARCHAR(64), item ${identifier}, watched BIGINT,
    PRIMARY KEY(project,event_key), FOREIGN KEY(project,item) REFERENCES reco_items(project,id)
    ${inline('reco_events')}
  )${engine}`)
  await db.execute(sql`CREATE TABLE IF NOT EXISTS reco_usage(
    project VARCHAR(64) NOT NULL, period VARCHAR(7) NOT NULL,
    events BIGINT NOT NULL, recommendations BIGINT NOT NULL,
    PRIMARY KEY(project,period), FOREIGN KEY(project) REFERENCES reco_projects(id)
  )${engine}`)
  await db.execute(sql`CREATE TABLE IF NOT EXISTS reco_receipts(
    project VARCHAR(64) NOT NULL, request_key VARCHAR(64) NOT NULL, viewer VARCHAR(64) NOT NULL,
    requested INTEGER NOT NULL, received BIGINT NOT NULL,
    PRIMARY KEY(project,request_key), FOREIGN KEY(project) REFERENCES reco_projects(id)
    ${inline('reco_receipts')}
  )${engine}`)
  await db.execute(sql`CREATE TABLE IF NOT EXISTS reco_deletions(
    project VARCHAR(64) NOT NULL, viewer VARCHAR(64) NOT NULL, expires BIGINT NOT NULL,
    PRIMARY KEY(project,viewer), FOREIGN KEY(project) REFERENCES reco_projects(id)
  )${engine}`)
  await db.execute(sql`CREATE TABLE IF NOT EXISTS reco_catalog(
    project VARCHAR(64) PRIMARY KEY, version BIGINT NOT NULL, payload ${payload} NOT NULL,
    checksum VARCHAR(64) NOT NULL, FOREIGN KEY(project) REFERENCES reco_projects(id)
  )${engine}`)
  await db.execute(sql`CREATE TABLE IF NOT EXISTS reco_model(
    project VARCHAR(64) NOT NULL, source ${identifier} NOT NULL, payload ${payload} NOT NULL,
    checksum VARCHAR(64) NOT NULL, PRIMARY KEY(project,source),
    FOREIGN KEY(project) REFERENCES reco_catalog(project) ON DELETE CASCADE,
    FOREIGN KEY(project,source) REFERENCES reco_items(project,id)
  )${engine}`)
  if (pg) {
    await Array.fromAsync(indexes, ([table, name, columns]) =>
      db.execute(sql`CREATE INDEX IF NOT EXISTS ${sql.identifier(name)}
      ON ${sql.identifier(table)} (${sql.raw(columns)})`),
    )
  }
  const conflict = pg ? sql`ON CONFLICT DO NOTHING` : sql`ON DUPLICATE KEY UPDATE id=1`
  await db.execute(sql`INSERT INTO reco_schema(id,version) VALUES(1,1) ${conflict}`)
}

export async function openDatabase(url: string) {
  const { postgres: pg, options } = settings(url)
  if (pg) {
    const pool = new Pool({
      ...options,
      ssl: options.ssl ?? false,
      max: 4,
      connectionTimeoutMillis: 10000,
    })
    pool.on('error', () =>
      process.stderr.write('Database connection lost. The next request will reconnect.\n'),
    )
    const db = pgDrizzle({ client: pool, paramsInErrors: false })
    try {
      await db.transaction((tx) => migrate(tx, true), { isolationLevel: 'read committed' })
      return { db, pg: true as const, close: () => pool.end() }
    } catch (error) {
      await pool.end()
      throw error
    }
  }
  const pool = createPool({
    ...options,
    connectionLimit: 4,
    charset: 'utf8mb4',
    supportBigNumbers: true,
  })
  const db = mysql({ client: pool, paramsInErrors: false })
  try {
    // InnoDB commits DDL implicitly. Each migration step can run again after a crash.
    const connection = await pool.getConnection()
    try {
      await migrate(mysql({ client: connection, paramsInErrors: false }), false)
    } finally {
      connection.release()
    }
    return { db, pg: false as const, close: () => pool.end() }
  } catch (error) {
    await pool.end()
    throw error
  }
}

export async function connectNetwork(url: string, projectId: string) {
  const { db, pg, close } = await openDatabase(url)
  try {
    const id = digest(projectId)
    const project = { id, secret: randomBytes(32).toString('hex') }
    if (pg) {
      await db.transaction(
        async (tx) => {
          await tx.insert(pgProjects).values(project).onConflictDoNothing()
        },
        { isolationLevel: 'read committed' },
      )
    } else await db.insert(mysqlProjects).values(project).onDuplicateKeyUpdate({ set: { id } })
    const session: Database = db
    const [row] = await session.execute(
      sql`SELECT secret FROM reco_projects WHERE id=${id}`,
      'objects',
    )
    if (typeof row?.['secret'] !== 'string') throw new Error('Missing project')
    return { db: session, id, hash: signWith(row['secret']), close, pg }
  } catch (error) {
    await close()
    throw error
  }
}

function shouldVerifyTls(url: URL) {
  const mode = url.searchParams.get('sslmode')
  if (
    url.searchParams.size > Number(mode !== null) ||
    (mode !== null && !['verify-full', 'require', 'disable'].includes(mode))
  )
    throw new Error('Unsupported database URL options')
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  return mode === null ? !local : mode !== 'disable'
}
