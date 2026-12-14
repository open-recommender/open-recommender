import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { relative } from 'node:path'

// Keep strict declaration checks. Remove this baseline when upgrading Drizzle RC.6.
const result = spawnSync(
  process.execPath,
  ['node_modules/typescript/bin/tsc', '--noEmit', '--pretty', 'false'],
  { encoding: 'utf8' },
)
if (result.error) throw result.error
if (result.status !== 0) {
  const root = relative('.', realpathSync('node_modules/drizzle-orm'))
  const expected = [
    ['mysql-core', 30, 'MySqlDatabaseBuilders'],
    ['pg-core', 34, 'PgDatabaseBuilders'],
    ['sqlite-core', 27, 'SQLiteDatabaseBuilders'],
  ] as const
  const baseline = expected
    .map(
      ([dialect, line, name]) =>
        `${root}/${dialect}/db.d.ts(${line},13): error TS2304: Cannot find name '${name}'.`,
    )
    .join('\n')
  if (
    !root.includes('drizzle-orm@1.0.0-rc.6_') ||
    result.status !== 1 ||
    result.stderr ||
    result.stdout.trim() !== baseline
  ) {
    process.stderr.write(result.stdout + result.stderr)
    process.exitCode = 1
  } else {
    process.stderr.write(
      'Drizzle RC.6 has three known missing builder declarations. All other types passed.\n',
    )
  }
}
