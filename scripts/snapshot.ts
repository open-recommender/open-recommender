import { checkSqlitePath } from '../api/sqlite-files.ts'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync, backup } from 'node:sqlite'

function checkCopy(path: string) {
  using db = new DatabaseSync(path)
  // Only the application may upgrade a restored v1 database.
  const version = db.prepare('PRAGMA user_version').get()?.['user_version']
  if (version !== 1 && version !== 2 && version !== 3)
    throw new Error('Unsupported database version')
  if (!db.prepare('SELECT 1 FROM projects LIMIT 1').get()) throw new Error('No projects found')
  const check = db.prepare('PRAGMA integrity_check').get()
  if (check?.['integrity_check'] !== 'ok' || db.prepare('PRAGMA foreign_key_check').get())
    throw new Error('Database integrity check failed')
  // Let readers open the single file on read-only media without creating WAL sidecars.
  if (db.prepare('PRAGMA journal_mode=DELETE').get()?.['journal_mode'] !== 'delete')
    throw new Error('Could not make a standalone snapshot')
}

const [mode, file] = process.argv.slice(2)
if ((mode !== 'backup' && mode !== 'restore') || !file)
  throw new Error('Usage: node scripts/snapshot.ts backup|restore SNAPSHOT')
if (process.env['DATABASE_URL'] !== undefined)
  throw new Error(
    'This snapshot command only supports SQLite. Use the configured database backup tools.',
  )
const live = process.env['DB_PATH'] ?? 'recommender.sqlite'
const source = realpathSync(mode === 'backup' ? live : file)
const destination = mode === 'backup' ? file : live
const stage = mkdtempSync(join(dirname(destination), '.snapshot-'))
try {
  const copy = join(stage, 'copy.sqlite')
  if (mode === 'backup' || existsSync(source + '-wal') || existsSync(source + '-journal')) {
    // SQLite includes committed changes still in the live WAL.
    using db = new DatabaseSync(source, { readOnly: true })
    await backup(db, copy)
  } else {
    // Older standalone snapshots retain WAL mode. Open only the writable copy.
    copyFileSync(source, copy)
  }
  chmodSync(copy, 0o600)
  checkCopy(copy)
  // Publish the checked file in one step. An existing destination always wins.
  checkSqlitePath(destination)
  linkSync(copy, destination)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
