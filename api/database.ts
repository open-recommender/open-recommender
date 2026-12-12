import { createHmac } from 'node:crypto'
import { DatabaseSync, type SQLTagStore } from 'node:sqlite'
import type { Engine } from '../runtime/engine.ts'
import { ApiError, type Limits } from './store.ts'

export interface Options {
  path: string
  engine: Engine
  projectId?: string
  limits?: Limits
}

export interface Project {
  id: string
  sql: SQLTagStore
  engine: Engine
  limits: Limits
  hash: (...parts: (number | string)[]) => string
  write: <T>(operation: () => T) => T
  close: () => void
}

export function integer(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new ApiError('unavailable')
  return value
}

export function text(value: unknown) {
  if (typeof value !== 'string') throw new ApiError('unavailable')
  return value
}

const schema = `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    secret TEXT NOT NULL DEFAULT (hex(randomblob(32))),
    revision INTEGER NOT NULL DEFAULT 0,
    personalized INTEGER NOT NULL DEFAULT 0,
    trained_revision INTEGER,
    trained_at INTEGER,
    version INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE items (
    project TEXT NOT NULL REFERENCES projects(id),
    id TEXT NOT NULL, tie TEXT NOT NULL,
    blocked INTEGER NOT NULL DEFAULT 0,
    seed INTEGER, popular INTEGER,
    PRIMARY KEY (project,id)
  ) STRICT;
  CREATE INDEX seed_order ON items(project,seed) WHERE seed IS NOT NULL;
  CREATE INDEX popularity_order ON items(project,popular) WHERE popular IS NOT NULL;

  CREATE TABLE events (
    sequence INTEGER PRIMARY KEY,
    project TEXT NOT NULL,
    key TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    received INTEGER NOT NULL,
    event TEXT, user TEXT, item TEXT, watched INTEGER,
    UNIQUE(project,key),
    FOREIGN KEY(project,item) REFERENCES items(project,id)
  ) STRICT;
  CREATE INDEX history ON events(project,user,watched,event);
  CREATE INDEX exclusions ON events(project,user,item,watched);
  CREATE INDEX recent ON events(project,watched);
  CREATE INDEX received ON events(project,received);

  CREATE TABLE usage (
    project TEXT NOT NULL REFERENCES projects(id),
    month TEXT NOT NULL,
    events INTEGER NOT NULL,
    recommendations INTEGER NOT NULL,
    PRIMARY KEY (project,month)
  ) STRICT;
  CREATE TABLE receipts (
    project TEXT NOT NULL REFERENCES projects(id),
    key TEXT NOT NULL,
    user TEXT NOT NULL,
    requested INTEGER NOT NULL,
    received INTEGER NOT NULL,
    PRIMARY KEY (project,key)
  ) STRICT;
  CREATE INDEX expire_receipts ON receipts(project,received);
  CREATE INDEX delete_receipts ON receipts(project,user);
  CREATE TABLE deletions (
    project TEXT NOT NULL REFERENCES projects(id),
    user TEXT NOT NULL,
    expires INTEGER NOT NULL,
    PRIMARY KEY (project,user)
  ) STRICT;

  CREATE TABLE model (
    project TEXT NOT NULL,
    source TEXT NOT NULL,
    version INTEGER NOT NULL,
    payload TEXT NOT NULL, checksum TEXT NOT NULL,
    PRIMARY KEY (project,version,source),
    FOREIGN KEY(project,source) REFERENCES items(project,id)
  ) STRICT;
  PRAGMA user_version = 1;
`

function transaction<T>(db: DatabaseSync, operation: () => T) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

export function connect({
  path,
  engine,
  projectId: id = 'default',
  limits = {},
}: Options): Project {
  if (!id || !id.isWellFormed() || id.includes('\0')) throw new Error('Invalid project ID')
  for (const cap of Object.values(limits)) {
    if (!Number.isSafeInteger(cap) || cap < 0) throw new Error('Invalid usage limit')
  }
  const db = new DatabaseSync(path, { timeout: 5000, enableForeignKeyConstraints: true })
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON')
    const sql = db.createTagStore()
    const write = <T>(operation: () => T) => transaction(db, operation)
    const secret = write(() => {
      const version = integer(sql.get`PRAGMA user_version`?.['user_version'])
      if (version === 0) db.exec(schema)
      if (version > 1) throw new Error('Unsupported database version')
      sql.run`INSERT INTO projects(id) VALUES(${id}) ON CONFLICT DO NOTHING`
      return text(sql.get`SELECT secret FROM projects WHERE id=${id}`?.['secret'])
    })
    return {
      id,
      engine,
      limits,
      sql,
      write,
      hash: (...parts) => createHmac('sha256', secret).update(JSON.stringify(parts)).digest('hex'),
      close: () => {
        db.close()
      },
    }
  } catch (error) {
    db.close()
    throw error
  }
}
