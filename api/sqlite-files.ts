import { existsSync, lstatSync } from 'node:fs'

// SQLite may replay an old log when a new main file reuses its name.
export function checkSqlitePath(path: string) {
  if (path === ':memory:' || existsSync(path)) return
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (lstatSync(path + suffix, { throwIfNoEntry: false }))
      throw new Error('SQLite sidecar exists. Choose a fresh destination path.')
  }
}
