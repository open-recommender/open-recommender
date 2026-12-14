import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { openDatabase, type Session } from '../api/network-db.ts'
import { openNetwork } from '../api/network.ts'
import { openSqlite } from '../api/sqlite.ts'
import { DAY, RETENTION } from '../api/store.ts'
import { loadEngine } from '../runtime/engine.ts'

const engine = loadEngine(readFileSync(new URL('../engine/dist/engine_bg.wasm', import.meta.url)))
const now = Date.parse('2026-12-13T00:00:00Z')
const old = now - 20 * DAY
const query = { userId: 'viewer', limit: 10, key: 'retry' }
const saved = { eventId: 'saved', userId: 'viewer', itemId: 'A', occurredAt: now + 1 }
const late = { eventId: 'late', userId: 'late', itemId: 'A', occurredAt: now - RETENTION }

function snapshot(path: string, file: string) {
  const source = openSqlite({ engine, path })
  try {
    source.seed(['A', 'A ', 'a', '🍎'.repeat(32), '김치'])
    source.track(late, old)
    source.track({ ...saved, userId: 'deleted', eventId: 'gone', occurredAt: old }, old)
    source.deleteUser('deleted', old)
    source.block('blocked')
    source.maintain(now)
    for (let i = 0; i < 520; i++) {
      const itemId = ['A', 'A ', 'a', '🍎'.repeat(32)][i % 4]
      assert.ok(itemId)
      source.track({ eventId: String(i), itemId, userId: 'guide', occurredAt: now - 520 + i }, now)
    }
    source.train(now)
    source.track(saved, now)
    source.recommend(query, now)
  } finally {
    source.close()
  }
  const result = spawnSync(process.execPath, ['scripts/snapshot.ts', 'backup', file], {
    env: { DB_PATH: path },
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  // Only this synthetic file in a private test directory is shared with container uid 1000.
  chmodSync(file, 0o444)
}

function transfer(file: string) {
  const container = process.env['TEST_DB_CONTAINER']
  assert.ok(container)
  return spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--pull',
      'never',
      '--network',
      'container:' + container,
      '-v',
      file + ':/backup.sqlite:ro',
      '-e',
      'DATABASE_URL',
      process.env['DATABASE_TEST_IMAGE'] ?? 'open-recommender:local',
      'node',
      'scripts/migrate.ts',
      '/backup.sqlite',
    ],
    { encoding: 'utf8', timeout: 60_000 },
  )
}

await test('SQLite transfer is atomic, preserves state and never overwrites a project', async (t) => {
  const url = process.env['TEST_DATABASE_URL']
  assert.ok(url && new URL(url).hostname === '127.0.0.1')
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'reco-migrate-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })
  const path = join(root, 'source.sqlite')
  const file = join(root, 'snapshot.sqlite')
  snapshot(path, file)
  const bytes = readFileSync(file)
  const connection = await openDatabase(url)
  const db: Session = connection.db
  t.after(connection.close)
  // Force an error at the last table, after all watch and billing rows.
  await db.execute(sql`ALTER TABLE reco_model ADD CONSTRAINT reject_copy CHECK (checksum='')`)
  const failed = transfer(file)
  assert.equal(failed.status, 1, failed.stderr)
  assert.match(failed.stderr, /Transfer failed/u)
  assert.doesNotMatch(failed.stderr, /reco_model|reject_copy|viewer|guide/u)
  assert.deepEqual(await db.execute(sql`SELECT id FROM reco_projects`, 'objects'), [])
  assert.deepEqual(await db.execute(sql`SELECT event_key FROM reco_events`, 'objects'), [])
  await db.execute(
    url.startsWith('mysql:')
      ? sql`ALTER TABLE reco_model DROP CHECK reject_copy`
      : sql`ALTER TABLE reco_model DROP CONSTRAINT reject_copy`,
  )
  const copied = transfer(file)
  assert.equal(copied.status, 0, copied.stderr)
  const source = openSqlite({ engine, path })
  t.after(source.close)
  const dest = await openNetwork({ engine, url })
  t.after(dest.close)
  assert.deepEqual(await dest.status(old), source.status(old))
  assert.deepEqual(await dest.status(now), source.status(now))
  assert.deepEqual(await dest.track(saved, now), { duplicate: true })
  assert.deepEqual(await dest.track(late, now), { duplicate: true })
  await assert.rejects(dest.track({ ...saved, itemId: 'a' }, now), { code: 'idempotency_conflict' })
  await assert.rejects(dest.recommend({ ...query, limit: 2 }, now), {
    code: 'idempotency_conflict',
  })
  await assert.rejects(dest.recommend({ ...query, userId: 'deleted' }, now), {
    code: 'user_deleted',
  })
  await assert.rejects(dest.track({ ...saved, eventId: 'new', itemId: 'blocked' }, now), {
    code: 'item_blocked',
  })
  const fresh = { ...query, userId: 'fresh', key: 'other' }
  assert.equal(source.recommend(query, now).strategy, 'personalized')
  assert.deepEqual(await dest.recommend(query, now), source.recommend(query, now))
  assert.deepEqual(await dest.recommend(fresh, now), source.recommend(fresh, now))
  assert.deepEqual(await dest.status(now), source.status(now))
  await dest.block('a', now)
  source.block('a')
  const occupied = transfer(file)
  assert.equal(occupied.status, 1, occupied.stderr)
  assert.match(occupied.stderr, /already contains/u)
  assert.deepEqual(readFileSync(file), bytes)
  assert.deepEqual(await dest.recommend(query, now), source.recommend(query, now))
  assert.deepEqual(await dest.train(now), source.train(now))
  assert.deepEqual(await dest.recommend(query, now), source.recommend(query, now))

  await db.execute(sql`UPDATE reco_catalog SET checksum='broken'`)
  const cold = { ...query, userId: 'cold', key: 'new-key' }
  await assert.rejects(dest.recommend(cold, now), { code: 'unavailable' })
  await assert.rejects(dest.recommend(query, now), { code: 'unavailable' })
  assert.deepEqual(await dest.status(now), source.status(now))
  await dest.train(now)
  assert.equal((await dest.recommend({ ...cold, limit: 1 }, now)).strategy, 'popular')
})
