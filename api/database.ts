import { checkSqlitePath } from './sqlite-files.ts'
import { CatalogCache } from './ranking.ts'
import { DatabaseSync } from 'node:sqlite'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-sqlite'
import type { Engine } from '../runtime/engine.ts'
import { prepare } from './queries.ts'
import type { Limits } from './store.ts'
import { integer, signWith, text, validateOptions } from './policy.ts'

export interface Options {
  path: string
  engine: Engine
  projectId?: string
  limits?: Limits
}

export type Project = ReturnType<typeof connect>
export const immediate = { behavior: 'immediate' } as const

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
`

// v1 kept a truncated model without the frequencies required for ML-1M.
// Preserve the opt-in and version counter, then retrain on the next maintenance pass.
const pctm = `
  CREATE TABLE model_catalog (
    project TEXT NOT NULL REFERENCES projects(id),
    version INTEGER NOT NULL,
    payload TEXT NOT NULL, checksum TEXT NOT NULL,
    PRIMARY KEY (project,version)
  ) STRICT;
`
const modelSchema = `
  CREATE TABLE model (
    project TEXT NOT NULL,
    source TEXT NOT NULL,
    version INTEGER NOT NULL,
    payload ANY NOT NULL CHECK(typeof(payload) IN ('text','blob')), checksum TEXT NOT NULL,
    PRIMARY KEY (project,version,source),
    FOREIGN KEY(project,version) REFERENCES model_catalog(project,version) ON DELETE CASCADE,
    FOREIGN KEY(project,source) REFERENCES items(project,id)
  ) STRICT;
  PRAGMA user_version = 3;
`

export function connect({ path, engine, projectId: id = 'default', limits = {} }: Options) {
  validateOptions(id, limits)
  checkSqlitePath(path)
  const client = new DatabaseSync(path, { timeout: 5000, enableForeignKeyConstraints: true })
  try {
    client.exec('PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON')
    const db = drizzle({ client })
    const secret = db.transaction((tx) => {
      const version = integer(tx.get(sql`PRAGMA user_version`)?.['user_version'])
      if (version < 0 || version > 3) throw new Error('Unsupported database version')
      if (version === 0) client.exec(schema)
      if (version === 1) {
        client.exec(`DROP TABLE model;
          UPDATE projects SET revision=revision+1, trained_revision=NULL, trained_at=NULL
          WHERE personalized=1`)
      }
      if (version < 2) client.exec(pctm + modelSchema)
      if (version === 2) {
        client.exec(`ALTER TABLE model RENAME TO legacy_model;
          ${modelSchema}
          INSERT INTO model SELECT project,source,version,payload,checksum FROM legacy_model;
          DROP TABLE legacy_model;`)
      }
      client.exec('CREATE INDEX IF NOT EXISTS blocked_items ON items(project,id) WHERE blocked=1')
      tx.run(sql`INSERT INTO projects(id) VALUES(${id}) ON CONFLICT DO NOTHING`)
      return text(tx.get(sql`SELECT secret FROM projects WHERE id=${id}`)?.['secret'])
    }, immediate)
    const cache = new CatalogCache()
    return {
      cache,
      id,
      engine,
      limits,
      db,
      queries: prepare(db, id),
      hash: signWith(secret),
      close: () => {
        cache.clear()
        client.close()
      },
    }
  } catch (error) {
    client.close()
    throw error
  }
}
