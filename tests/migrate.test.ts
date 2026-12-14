import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { openSqlite } from '../api/sqlite.ts'
import { loadEngine } from '../runtime/engine.ts'

const migrate = fileURLToPath(new URL('../scripts/migrate.ts', import.meta.url))
const backup = fileURLToPath(new URL('../scripts/snapshot.ts', import.meta.url))
const engine = loadEngine(readFileSync(new URL('../engine/dist/engine_bg.wasm', import.meta.url)))
const invalidUrl = 'private-scheme://private-login:private-password@private-host/private-database'

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 10_000 })
  assert.ifError(result.error)
  return result
}

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'private-migrate-'))
  t.after(() => {
    rmSync(cwd, { recursive: true, force: true })
  })
  const live = join(cwd, 'live.sqlite')
  const snapshot = join(cwd, 'snapshot.sqlite')
  const now = Date.now()
  const store = openSqlite({ path: live, engine })
  try {
    for (const itemId of ['private-first-item', 'private-second-item']) {
      store.track({ userId: 'private-viewer', itemId, eventId: itemId, occurredAt: now }, now)
    }
    assert.deepEqual(store.train(now), { modelVersion: 'v1' })
  } finally {
    store.close()
  }
  const result = run(cwd, [backup, 'backup', snapshot], { DB_PATH: live })
  assert.equal(result.status, 0, result.stderr)
  return { cwd, snapshot }
}

function reject(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  kind: 'arguments' | 'snapshot' | 'configuration',
) {
  const result = run(cwd, [migrate, ...args], env)
  assert.ok(result.status, result.stdout)
  assert.doesNotMatch(result.stdout + result.stderr, /private-/u)
  assert.match(result.stderr, kind === 'configuration' ? /DATABASE_URL/u : /snapshot/iu)
  if (kind === 'snapshot') assert.doesNotMatch(result.stderr, /DATABASE_URL/u)
}

await test('rejects invalid migration arguments and configuration without disclosing inputs', (t) => {
  const { cwd, snapshot } = fixture(t)
  const env = { DATABASE_URL: invalidUrl }
  const original = readFileSync(snapshot)
  reject(cwd, [], env, 'arguments')
  reject(cwd, [snapshot, 'private-extra'], env, 'arguments')
  reject(cwd, [join(cwd, 'private-missing.sqlite')], env, 'snapshot')
  reject(cwd, [snapshot], {}, 'configuration')
  reject(cwd, [snapshot], env, 'configuration')
  assert.deepEqual(readFileSync(snapshot), original)
})

const invalidSql = {
  'version 1': 'PRAGMA user_version=1',
  'future version': 'PRAGMA user_version=999',
  'multiple projects': "INSERT INTO projects(id) VALUES('private-second-project')",
  'non-default project': "UPDATE projects SET id='private-other-project'",
  'orphaned receipt': "UPDATE events SET item=NULL,project='private-orphan'",
  'missing signing key': "UPDATE projects SET secret=''",
  'broken foreign key': "UPDATE events SET item='private-unknown-item'",
  'WAL mode': 'PRAGMA journal_mode=WAL',
  'missing model row': "DELETE FROM model WHERE source='private-first-item'",
  'modified model row': "UPDATE model SET payload='[]'",
  'missing catalog': 'DELETE FROM model; DELETE FROM model_catalog',
  'modified catalog': "UPDATE model_catalog SET payload='[]'",
}

await test('rejects invalid snapshots before trying the destination and leaves the source intact', async (t) => {
  const { cwd, snapshot } = fixture(t)
  const env = { DATABASE_URL: invalidUrl }
  const cases = []
  for (const [label, sql] of Object.entries(invalidSql)) {
    cases.push(
      t.test(label, () => {
        const source = join(cwd, `private-${label}.sqlite`)
        copyFileSync(snapshot, source)
        {
          using db = new DatabaseSync(source, { enableForeignKeyConstraints: false })
          db.exec(sql)
        }
        const original = readFileSync(source)
        reject(cwd, [source], env, 'snapshot')
        assert.deepEqual(readFileSync(source), original)
        assert.deepEqual(
          readdirSync(cwd).filter((file) => file.startsWith(basename(source))),
          [basename(source)],
        )
      }),
    )
  }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    cases.push(
      t.test(`adjacent ${suffix} file`, () => {
        const source = join(cwd, `private-sidecar${suffix}.sqlite`)
        const sidecar = source + suffix
        copyFileSync(snapshot, source)
        writeFileSync(sidecar, 'private-sidecar-contents')
        reject(cwd, [source], env, 'snapshot')
        assert.deepEqual(readFileSync(source), readFileSync(snapshot))
        assert.equal(readFileSync(sidecar, 'utf8'), 'private-sidecar-contents')
      }),
    )
  }
  cases.push(
    t.test('not a SQLite database', () => {
      const source = join(cwd, 'private-text-file.sqlite')
      writeFileSync(source, 'private-file-contents')
      reject(cwd, [source], env, 'snapshot')
      assert.equal(readFileSync(source, 'utf8'), 'private-file-contents')
    }),
  )
  await Promise.all(cases)
})
