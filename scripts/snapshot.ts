import { closeSync, openSync, unlinkSync } from 'node:fs'
import { DatabaseSync, backup } from 'node:sqlite'

const [mode, file] = process.argv.slice(2)
if ((mode !== 'backup' && mode !== 'restore') || !file)
  throw new Error('Usage: node scripts/snapshot.ts backup|restore SNAPSHOT')
const live = process.env['DB_PATH'] ?? 'recommender.sqlite'
const [source, destination] = mode === 'backup' ? [live, file] : [file, live]
const db = new DatabaseSync(source, { readOnly: true })
try {
  // Preserve v1 backups. Only the first writable connection upgrades the restored copy.
  const version = db.prepare('PRAGMA user_version').get()?.['user_version']
  if (version !== 1 && version !== 2) throw new Error('Unsupported database version')
  if (!db.prepare('SELECT 1 FROM projects LIMIT 1').get()) throw new Error('No projects found')
  const check = db.prepare('PRAGMA integrity_check').get()
  if (check?.['integrity_check'] !== 'ok' || db.prepare('PRAGMA foreign_key_check').get())
    throw new Error('Database integrity check failed')
  // Both directions require a fresh path. Restoring never replaces a live file.
  closeSync(openSync(destination, 'wx', 0o600))
  try {
    await backup(db, destination)
  } catch (error) {
    unlinkSync(destination)
    throw error
  }
} finally {
  db.close()
}
