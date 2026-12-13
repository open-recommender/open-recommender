import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { settings } from '../api/network-db.ts'

void test('database URLs keep byte escapes, driver defaults and verified TLS', () => {
  const tls = { rejectUnauthorized: true, verifyIdentity: true }
  for (const protocol of ['postgres', 'postgresql', 'mysql', 'mariadb']) {
    const pg = protocol.startsWith('postgres')
    const prefix = protocol + '://user%40org:p%2B%3A%2F%40@'
    assert.deepEqual(settings(prefix + 'db.example/one%20two'), {
      postgres: pg,
      options: {
        host: 'db.example',
        port: pg ? 5432 : 3306,
        user: 'user@org',
        password: 'p+:/@',
        database: 'one two',
        ssl: tls,
      },
    })
    assert.equal(settings(prefix + '[::1]:5433/test').options.port, 5433)
    assert.equal(settings(prefix + '127.0.0.1/test').options.ssl, undefined)
    assert.deepEqual(settings(prefix + 'localhost/test?sslmode=require').options.ssl, tls)
    assert.deepEqual(settings(prefix + 'localhost/test?sslmode=verify-full').options.ssl, tls)
    assert.equal(settings(prefix + 'db.test/test?sslmode=disable').options.ssl, undefined)
  }
})

void test('unsupported database settings never silently open SQLite or log a credential', (t) => {
  for (const url of [
    '',
    'sqlite:///tmp/file',
    'https://user@host/db',
    'mysql://host/db',
    'postgres://user@host/',
    'postgres://user@host/name?x=y',
    'mysql://user@host/name?sslmode=oops',
    'mysql://user@host/name?sslmode=disable&sslmode=require',
  ])
    assert.throws(() => settings(url))
  const dir = mkdtempSync(join(tmpdir(), 'database-settings-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const marker = 'synthetic-credential'
  for (const args of [
    ['server.ts'],
    ['scripts/snapshot.ts', 'restore', join(dir, 'source.sqlite')],
  ]) {
    const result = spawnSync(process.execPath, args, {
      encoding: 'utf8',
      timeout: 10000,
      env: {
        API_KEY: crypto.randomUUID(),
        DB_PATH: join(dir, 'unexpected.sqlite'),
        DATABASE_URL: 'unknown://test:' + marker + '@localhost/invalid',
      },
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /DATABASE_URL|only supports SQLite/u)
    assert.ok(!(result.stdout + result.stderr).includes(marker))
  }
  assert.deepEqual(readdirSync(dir), [])
})
