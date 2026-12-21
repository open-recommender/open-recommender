import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, backup } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { loadEngine, type Engine } from '../runtime/engine.ts'
import { openHttpSqlite, openSqlite } from './sqlite.ts'
import { DAY } from './store.ts'
import { CatalogCache, rankModel } from './ranking.ts'
import { signWith } from './policy.ts'

const NOW = Date.parse('2026-12-13T00:00:00Z')
const engine = loadEngine(readFileSync(new URL('../engine/dist/engine_bg.wasm', import.meta.url)))
const query = { userId: 'U', limit: 3, key: undefined }
function interaction(itemId: string, offset = 0, userId = 'U') {
  return { userId, itemId, eventId: `${itemId}-${offset}`, occurredAt: NOW - offset }
}

function database(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'open-recommender-'))
  const path = join(directory, 'data.sqlite')
  const connections: (() => void)[] = []
  t.after(() => {
    for (const close of connections) close()
    rmSync(directory, { recursive: true, force: true })
  })
  function open(projectId: string, custom: Engine = engine) {
    const store = openSqlite({ engine: custom, path, projectId })
    connections.push(store.close)
    return store
  }
  return { path, open }
}

await test('existing SQLite stores index only blocked items on reopen', (t) => {
  const { path, open } = database(t)
  const first = openSqlite({ path, engine })
  first.seed(['A', 'B'])
  first.block('B')
  first.close()
  const old = new DatabaseSync(path)
  old.exec('DROP INDEX blocked_items')
  old.close()
  const store = open('default')
  const db = new DatabaseSync(path, { readOnly: true })
  t.after(() => {
    db.close()
  })
  const plan = db.prepare('EXPLAIN QUERY PLAN SELECT id FROM items WHERE project=? AND blocked=1')
  assert.match(String(plan.get('default')?.['detail']), /blocked_items/u)
  assert.deepEqual(store.recommend(query, NOW).items, ['A'])
  store.block('A')
  assert.deepEqual(store.recommend(query, NOW).items, [])
})

await test('file restart preserves receipts and project-scoped identities', (t) => {
  const { path, open } = database(t)
  const first = openSqlite({ path, projectId: 'P', engine })
  first.seed(['A', 'B'])
  first.track(interaction('A'), NOW)
  first.recommend({ ...query, key: 'retry' }, NOW)
  first.close()
  const p = open('P')
  const q = open('Q')
  assert.equal(p.track(interaction('A'), NOW).duplicate, true)
  assert.deepEqual(p.recommend({ ...query, key: 'retry' }, NOW).items, ['B'])
  assert.equal(q.track(interaction('A'), NOW).duplicate, false)
  assert.deepEqual(q.recommend({ ...query, key: 'retry' }, NOW).items, [])
  assert.deepEqual(p.status(NOW).usage, { events: 1, recommendations: 1, items: 2 })
  q.deleteUser('U', NOW)
  assert.deepEqual(p.recommend(query, NOW).items, ['B'])
})

await test('all retained interactions are excluded beyond the scoring window; late receipts survive cleanup', (t) => {
  const { open } = database(t)
  const store = open('P')
  store.seed(['old'])
  const old = interaction('old', 27 * DAY)
  store.track(old, NOW)
  for (let i = 0; i < 20; i++) store.track(interaction(`new-${i}`, i), NOW)
  assert.deepEqual(store.recommend(query, NOW).items, [])
  store.maintain(NOW + 8 * DAY)
  assert.deepEqual(store.recommend(query, NOW + 8 * DAY).items, ['old'])
  assert.equal(store.track(old, NOW + 8 * DAY).duplicate, true)
  store.block('old')
  assert.deepEqual(store.recommend(query, NOW + 8 * DAY).items, [])
})

await test('expiring a late event retrains once, expiring its receipt never retrains', (t) => {
  const { open } = database(t)
  const store = open('P')
  const late = interaction('old', 22 * DAY)
  store.track(late, NOW)
  store.track(interaction('A', -DAY), NOW + DAY)
  store.track(interaction('B', -DAY, 'other'), NOW + DAY)
  store.train(NOW + DAY)

  const refresh = NOW + 8 * DAY
  store.maintain(refresh)
  assert.equal(store.status(refresh).modelVersion, 'v2')
  assert.equal(store.track(late, refresh).duplicate, true)
  assert.deepEqual(store.recommend(query, refresh).items, ['B'])

  const expiry = NOW + 28 * DAY
  store.maintain(expiry)
  assert.equal(store.status(expiry).modelVersion, 'v2')
  assert.equal(store.status(expiry).trainedAt, new Date(refresh).toISOString())
  assert.deepEqual(store.recommend(query, expiry).items, ['B'])
  assert.throws(() => store.track(late, expiry), { code: 'invalid_timestamp' })

  store.maintain(expiry + DAY)
  assert.equal(store.status(expiry + DAY).modelVersion, null)
  assert.equal(store.status(expiry + DAY).trainedAt, null)
})

await test('weekly changes train only after opt-in; corrupted rows fail without charging', (t) => {
  const { path, open } = database(t)
  const store = open('P')
  store.track(interaction('A', 2000, 'other'), NOW)
  store.track(interaction('B', 1000, 'other'), NOW)
  store.train(NOW)
  store.track(interaction('A'), NOW)
  store.maintain(NOW + DAY)
  assert.equal(store.status(NOW + DAY).modelVersion, 'v1')
  assert.equal(store.recommend(query, NOW + DAY).strategy, 'personalized')
  const db = new DatabaseSync(path)
  db.exec("UPDATE model SET payload='corrupted'")
  db.close()
  assert.throws(() => store.recommend(query, NOW + DAY), { code: 'unavailable' })
  assert.equal(store.status(NOW + DAY).usage.recommendations, 1)
  store.maintain(NOW + 7 * DAY)
  assert.equal(store.status(NOW + 7 * DAY).modelVersion, 'v2')
  store.maintain(NOW + 14 * DAY)
  assert.equal(store.status(NOW + 14 * DAY).modelVersion, 'v2')
})

await test('invalid active catalog cannot bill a new viewer or consume their retry key', (t) => {
  const { path, open } = database(t)
  const store = open('P')
  store.track(interaction('A'), NOW)
  store.train(NOW)
  using db = new DatabaseSync(path)
  db.exec("UPDATE model_catalog SET payload='[]'")
  const cold = { ...query, userId: 'new', key: 'retry' }
  assert.throws(() => store.recommend(cold, NOW), { code: 'unavailable' })
  assert.equal(store.status(NOW).usage.recommendations, 0)
  store.train(NOW)
  assert.deepEqual(store.recommend({ ...cold, limit: 1 }, NOW).items, ['A'])
  assert.equal(store.status(NOW).usage.recommendations, 1)
})

await test('deletion during training cannot republish a stale version', (t) => {
  const { open } = database(t)
  const writer = open('P')
  writer.track(interaction('A', 100), NOW)
  writer.track(interaction('B'), NOW)
  writer.train(NOW)
  const concurrent = open('P', {
    ...engine,
    trainStorage(input) {
      writer.deleteUser('U', NOW)
      return engine.trainStorage(input)
    },
  })
  assert.throws(() => concurrent.train(NOW), { code: 'unavailable' })
  assert.equal(writer.status(NOW).modelVersion, null)
  assert.equal(writer.recommend({ ...query, userId: 'another' }, NOW).strategy, 'empty')
})

await test('invalid engine output fails closed without quota or receipt side effects', (t) => {
  const { open } = database(t)
  const broken = open('P', { ...engine, rank: () => ({ items: ['blocked'], strategy: 'seed' }) })
  broken.block('blocked')
  assert.throws(() => broken.recommend({ ...query, key: 'retry' }, NOW), { code: 'unavailable' })
  assert.equal(broken.status(NOW).usage.recommendations, 0)
  const restored = open('P')
  restored.recommend({ ...query, key: 'retry', limit: 1 }, NOW)
  assert.equal(restored.status(NOW).usage.recommendations, 1)
})

await test('singleton histories train a prior, frozen across later watches and restarts', (t) => {
  const { path, open } = database(t)
  const first = openSqlite({ path, engine, projectId: 'P' })
  first.track(interaction('A'), NOW)
  first.track(interaction('B', 1, 'viewer1'), NOW)
  first.track(interaction('B', 2, 'viewer2'), NOW)
  first.track(interaction('C', 1, 'viewer3'), NOW)
  assert.deepEqual(first.train(NOW), { modelVersion: 'v1' })
  first.close()
  const store = open('P')
  // Negative popularity correction ranks less frequent C above B without any links.
  assert.deepEqual(store.recommend(query, NOW), {
    items: ['C', 'B'],
    strategy: 'personalized',
    modelVersion: 'v1',
  })
  store.track(interaction('C', 2, 'viewer3'), NOW)
  store.track(interaction('C', 3, 'viewer3'), NOW)
  store.track(interaction('new', 0, 'another'), NOW)
  assert.deepEqual(store.recommend(query, NOW).items, ['C', 'B'])
  assert.equal(store.recommend({ ...query, userId: 'another' }, NOW).strategy, 'personalized')
  store.train(NOW)
  assert.deepEqual(store.recommend(query, NOW).items, ['new', 'B', 'C'])
})

await test('use 200 chronological watches, but exclude the entire retained history and live blocks', (t) => {
  const { open } = database(t)
  const store = open('P', {
    ...engine,
    rank(input, prepared) {
      assert.equal(input.pctm?.profile, 'ml1m')
      assert.equal(input.history.length, 200)
      assert.equal(input.history[0], 'signal')
      assert.equal(input.history.at(-1), 'unknown')
      assert.deepEqual(
        new Set([...input.history, ...input.excluded]),
        new Set(['old', 'signal', 'unknown', 'blocked']),
      )
      assert.deepEqual(input.popular, [])
      assert.deepEqual(input.seed, [])
      assert.ok(prepared)
      return engine.rank(input, prepared)
    },
  })
  store.track(interaction('old', 300), NOW)
  store.track(interaction('signal', 250), NOW)
  store.track(interaction('blocked', 5, 'mentor'), NOW)
  store.track(interaction('allowed', 4, 'mentor'), NOW)
  store.train(NOW)
  store.block('blocked')
  for (let i = 0; i < 199; i++) store.track(interaction('unknown', i), NOW)
  assert.deepEqual(store.recommend(query, NOW).items, ['allowed'])
})

await test('failed replacement and corrupted frequencies cannot publish or bill a partial model', (t) => {
  const { open, path } = database(t)
  const store = open('P')
  store.track(interaction('A'), NOW)
  store.track(interaction('B', 3, 'another'), NOW)
  store.train(NOW)
  const db = new DatabaseSync(path)
  t.after(() => {
    db.close()
  })
  db.exec(`CREATE TRIGGER reject_publish BEFORE INSERT ON model
    BEGIN SELECT RAISE(ABORT,'reject publish'); END;`)
  store.track(interaction('C', 2, 'another'), NOW)
  assert.throws(() => store.train(NOW))
  assert.deepEqual(store.recommend(query, NOW), {
    items: ['B'],
    strategy: 'personalized',
    modelVersion: 'v1',
  })
  db.exec(`DROP TRIGGER reject_publish;
    UPDATE model_catalog SET payload='[["A",1],["B",55]]'`)
  assert.throws(() => store.recommend({ ...query, key: 'failed' }, NOW), { code: 'unavailable' })
  assert.equal(store.status(NOW).usage.recommendations, 1)
  store.train(NOW)
  assert.equal(store.recommend({ ...query, key: 'failed', limit: 1 }, NOW).modelVersion, 'v2')
  db.exec("DELETE FROM model WHERE source='A'")
  assert.throws(() => store.recommend(query, NOW), { code: 'unavailable' })
  store.disableModel()
  assert.equal(db.prepare('SELECT 1 FROM model_catalog').get(), undefined)
  assert.equal(db.prepare('SELECT 1 FROM model').get(), undefined)
})

function snapshot(mode: 'backup' | 'restore', path: string, file: string) {
  const script = fileURLToPath(new URL('../scripts/snapshot.ts', import.meta.url))
  execFileSync(process.execPath, [script, mode, file], {
    env: { ...process.env, DB_PATH: path },
    stdio: 'pipe',
  })
}

await test('a single read-only snapshot restores without its source directory being writable', async (t) => {
  const { path, open } = database(t)
  const store = open('P')
  store.track(interaction('A'), NOW)
  const directory = path + '.archive'
  mkdirSync(directory)
  const file = join(directory, 'snapshot.sqlite')
  const legacy = join(directory, 'legacy.sqlite')
  const restored = path + '.restored'
  snapshot('backup', path, file)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  {
    using live = new DatabaseSync(path, { readOnly: true })
    assert.equal(live.prepare('PRAGMA journal_mode').get()?.['journal_mode'], 'wal')
    await backup(live, legacy)
    using saved = new DatabaseSync(file, { readOnly: true })
    assert.equal(saved.prepare('PRAGMA journal_mode').get()?.['journal_mode'], 'delete')
  }
  store.track(interaction('B'), NOW)
  const bytes = readFileSync(file)
  assert.throws(() => {
    snapshot('backup', path, file)
  }, /EEXIST/u)
  assert.throws(() => {
    snapshot('restore', path, file)
  }, /EEXIST/u)
  chmodSync(file, 0o400)
  chmodSync(legacy, 0o400)
  chmodSync(directory, 0o500)
  try {
    snapshot('restore', restored, file)
    snapshot('restore', restored + '.legacy', legacy)
    assert.deepEqual(readdirSync(directory).toSorted(), ['legacy.sqlite', 'snapshot.sqlite'])
    assert.deepEqual(readFileSync(file), bytes)
  } finally {
    chmodSync(directory, 0o700)
  }
  for (const copy of [restored, restored + '.legacy']) {
    const recovered = openSqlite({ path: copy, projectId: 'P', engine })
    t.after(recovered.close)
    assert.equal(recovered.track(interaction('A'), NOW).duplicate, true)
    assert.equal(recovered.status(NOW).usage.events, 1)
  }
  assert.equal(store.status(NOW).usage.events, 2)
})

await test('restore a v1 backup into a fresh file, invalidate truncated rows and retrain on opt-in', (t) => {
  const { path } = database(t)
  const start = openSqlite({ path, engine })
  start.track(interaction('A'), NOW)
  start.track(interaction('B', 1, 'other'), NOW)
  start.train(NOW)
  start.close()
  // Only the model storage differs between versions.
  const old = new DatabaseSync(path)
  old.exec(`DROP TABLE model;
    DROP TABLE model_catalog;
    CREATE TABLE model (
      project TEXT NOT NULL, source TEXT NOT NULL, version INTEGER NOT NULL,
      payload TEXT NOT NULL, checksum TEXT NOT NULL, PRIMARY KEY(project,version,source),
      FOREIGN KEY(project,source) REFERENCES items(project,id)
    ) STRICT;
    INSERT INTO model VALUES('default','A',1,'[]','old');
    PRAGMA user_version=1`)
  old.close()
  const file = path + '.backup'
  const restored = path + '.restored'
  snapshot('backup', path, file)
  snapshot('restore', restored, file)
  const store = openSqlite({ path: restored, engine })
  t.after(store.close)
  assert.equal(store.status(NOW).modelVersion, null)
  assert.equal(store.status(NOW).personalized, true)
  assert.equal(store.track(interaction('A'), NOW).duplicate, true)
  assert.equal(store.status(NOW).usage.events, 2)
  store.maintain(NOW)
  const response = { items: ['B'], strategy: 'personalized', modelVersion: 'v2' }
  assert.deepEqual(store.recommend(query, NOW), response)
  const original = new DatabaseSync(file, { readOnly: true })
  assert.equal(original.prepare('PRAGMA user_version').get()?.['user_version'], 1)
  original.close()
  snapshot('backup', restored, path + '.v2')
  snapshot('restore', path + '.copy', path + '.v2')
  const copy = openSqlite({ path: path + '.copy', engine })
  t.after(copy.close)
  assert.deepEqual(copy.recommend(query, NOW), response)
})

await test('warm rows still require current content, signatures and membership', (t) => {
  const { open, path } = database(t)
  const batches: number[] = []
  const store = open('P', {
    ...engine,
    rank(input, prepared) {
      batches.push(input.packed?.sources.length ?? input.stored?.length ?? input.rows.length)
      return engine.rank(input, prepared)
    },
  })
  store.track(interaction('A'), NOW)
  store.track(interaction('B', 3, 'another'), NOW)
  store.train(NOW)
  const first = store.recommend(query, NOW)
  assert.deepEqual(store.recommend(query, NOW), first)
  assert.deepEqual(batches, [1, 0])
  using db = new DatabaseSync(path)
  db.exec('CREATE TEMP TABLE original AS SELECT * FROM model')
  for (const mutation of [
    "UPDATE model SET checksum='invalid'",
    'UPDATE model SET payload=zeroblob(length(payload))',
    "UPDATE model SET payload='corrupted'",
    "DELETE FROM model WHERE source='A'",
  ]) {
    db.exec(mutation)
    assert.throws(() => store.recommend(query, NOW), { code: 'unavailable' })
    db.exec('DELETE FROM model; INSERT INTO model SELECT * FROM original')
    assert.deepEqual(store.recommend(query, NOW), first)
  }
  assert.equal(store.status(NOW).usage.recommendations, 6)
})

await test('a new valid signature replaces resident evidence and oversized rows are transient', () => {
  const cache = new CatalogCache()
  const hash = signWith('test')
  const payload = '[["a",1],["b",1],["c",1]]'
  const verified = cache.read(engine, hash, 1, {
    payload,
    checksum: hash('ml1m-catalog', 1, payload),
  })
  function top(data: string) {
    const checksum = hash('ml1m-row', 1, 'a', data)
    return rankModel(engine, hash, {
      version: 1,
      history: ['a'],
      excluded: ['a'],
      limit: 1,
      verified,
      records: [{ source: 'a', payload: data, checksum }],
    }).items
  }
  try {
    assert.deepEqual(top('[["b",1]]'), ['b'])
    assert.deepEqual(top('[["c",1]]'), ['c'])
    for (const bad of [
      '[',
      '[],"limit":7',
      '[["b",1],["b",1]]',
      '[["other",1]]',
      '[["b",0]]',
      '[["b",-1]]',
    ]) {
      assert.throws(() => top(bad), { code: 'unavailable' })
      assert.deepEqual(top('[["b",1]]'), ['b'])
    }
    assert.deepEqual(top(' '.repeat(4 * 1024 * 1024) + '[["b",1]]'), ['b'])
    assert.equal(verified.resident?.entries.size, 0)
    assert.deepEqual(top('[["c",1]]'), ['c'])
  } finally {
    cache.clear()
  }
})

await test('reuse the signed catalogue, across users but never versions or projects', (t) => {
  const { open } = database(t)
  let built = 0
  let freed = 0
  const observed: Engine = {
    ...engine,
    prepare(catalog) {
      assert.ok(typeof engine.prepare === 'function')
      const handle = engine.prepare(catalog)
      built++
      return {
        rank: (json) => handle.rank(json),
        free: () => {
          freed++
          handle.free()
        },
      }
    },
  }
  const a = open('A', observed)
  const b = open('B', observed)
  for (const store of [a, b]) {
    store.track(interaction('seen'), NOW)
    store.track(interaction(store === a ? 'one' : 'two', 1, 'other'), NOW)
    store.train(NOW)
  }
  assert.deepEqual(a.recommend(query, NOW).items, ['one'])
  assert.deepEqual(a.recommend({ ...query, userId: 'other' }, NOW).items, ['seen'])
  assert.deepEqual(b.recommend(query, NOW).items, ['two'])
  assert.equal(built, 2)
  const writer = open('A')
  writer.track(interaction('three', 2, 'other'), NOW)
  writer.train(NOW)
  assert.equal(a.recommend(query, NOW).modelVersion, 'v2')
  assert.equal(built, 3)
  assert.equal(freed, 1)
  a.block('one')
  assert.deepEqual(a.recommend(query, NOW).items, ['three'])
  a.deleteUser('other', NOW)
  b.disableModel()
  assert.equal(freed, 3)
})

await test('prepared and stateless ranking agree for changing histories, ties and exclusions', () => {
  assert.ok(typeof engine.prepare === 'function')
  const catalog: [string, number][] = Array.from({ length: 500 }, (_, i) => [
    String(i),
    1 + (i % 7),
  ])
  const prepared = engine.prepare(JSON.stringify(catalog))
  try {
    for (const width of [0, 2, 150]) {
      for (let i = 0; i < 60; i++) {
        const history = [String(i), 'unknown', String(i + 1)]
        const input: Parameters<Engine['rank']>[0] = {
          pctm: { profile: 'ml1m', catalog },
          history,
          rows: [String(i), String(i + 1)].map((source) => [
            source,
            Array.from({ length: width }, (_, j) => [String((j + i + 2) % 500), 1 + (j % 4)]),
          ]),
          excluded: [...history, '25', '26', '27', '25'],
          limit: 1 + (i % 50),
          seed: [],
          popular: [],
        }
        const expected = engine.rank(input)
        assert.deepEqual(engine.rank(input, prepared), expected)
        const stored: [string, string][] = input.rows.map(([source, edges]) => [
          source,
          JSON.stringify(edges),
        ])
        assert.deepEqual(engine.rank({ ...input, rows: [], stored }, prepared), expected)
        assert.throws(() => engine.rank({ ...input, stored }, prepared))
      }
    }
  } finally {
    prepared.free()
  }
})

await test('oversized catalogues take the stateless path and release a previous entry', () => {
  const cache = new CatalogCache()
  const hash = signWith('test')
  function read(count: number, prefix = '') {
    const payload = JSON.stringify(Array.from({ length: count }, (_, i) => [prefix + String(i), 1]))
    return cache.read(engine, hash, 1, { payload, checksum: hash('ml1m-catalog', 1, payload) })
  }
  try {
    assert.ok(read(2).prepared)
    assert.ok(read(50001).prepared)
    assert.ok(read(100000).prepared)
    assert.ok(read(100001).prepared)
    assert.ok(read(200000).prepared)
    assert.equal(read(200001).prepared, undefined)
    const large = read(20000, 'a'.repeat(110))
    assert.ok(large.prepared)
    assert.ok(large.resident && large.resident.maxBytes < 4 * 1024 * 1024)
    assert.equal(read(40000, 'a'.repeat(110)).prepared, undefined)
    assert.ok(read(2).prepared)
  } finally {
    cache.clear()
  }
})

await test('shared commits isolate retries, conflicts and quota failures across batches', async (t) => {
  const { path } = database(t)
  const store = openHttpSqlite({ path, engine, limits: { recommendations: 2 } })
  t.after(store.close)
  const one = { ...query, key: 'one' }
  const two = { ...query, key: 'two' }
  const requests = [one, { ...one, limit: 1 }, two, query, ...Array.from({ length: 30 }, () => one)]
  const pending = requests.map((request) => store.recommend(request, NOW))
  await Promise.all(
    pending.map(async (reply, index) => {
      if (index === 1) await assert.rejects(reply, { code: 'idempotency_conflict' })
      else if (index === 3) await assert.rejects(reply, { code: 'quota_exceeded' })
      else assert.deepEqual((await reply).items, [])
    }),
  )
  assert.equal(store.status(NOW).usage.recommendations, 2)
})

await test('failed ranking rolls back its own receipt before the next request', async (t) => {
  const { path } = database(t)
  let fail = true
  const store = openHttpSqlite({
    path,
    engine: {
      ...engine,
      rank(input) {
        if (!fail) return engine.rank(input)
        fail = false
        return { items: ['unknown'], strategy: 'seed' }
      },
    },
  })
  t.after(store.close)
  const first = store.recommend({ ...query, key: 'same' }, NOW)
  const second = store.recommend({ ...query, key: 'same', limit: 1 }, NOW)
  await assert.rejects(first, { code: 'unavailable' })
  assert.deepEqual((await second).items, [])
  assert.equal(store.status(NOW).usage.recommendations, 1)
})

await test('a failed outer commit rejects every reply and leaves no usage or receipt', async (t) => {
  const { path } = database(t)
  const store = openHttpSqlite({ path, engine })
  t.after(store.close)
  using db = new DatabaseSync(path)
  db.exec(`CREATE TABLE invalid(project TEXT REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER fail_commit AFTER INSERT ON receipts BEGIN
      INSERT INTO invalid VALUES('missing');
    END`)
  const results = await Promise.allSettled([
    store.recommend(query, NOW),
    store.recommend({ ...query, key: 'retry' }, NOW),
  ])
  assert.deepEqual(
    results.map((result) => result.status),
    ['rejected', 'rejected'],
  )
  assert.equal(store.status(NOW).usage.recommendations, 0)
  db.exec('DROP TRIGGER fail_commit')
  await store.recommend({ ...query, key: 'retry', limit: 1 }, NOW)
  assert.equal(store.status(NOW).usage.recommendations, 1)
})

await test('snapshot refuses an orphaned SQLite sidecar without modifying it', (t) => {
  const { path, open } = database(t)
  open('P')
  const file = path + '.snapshot'
  snapshot('backup', path, file)
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const target = path + '.new' + suffix.slice(1)
    writeFileSync(target + suffix, 'old')
    assert.throws(() => openSqlite({ path: target, engine }), /sidecar exists/u)
    assert.throws(() => {
      snapshot('restore', target, file)
    }, /sidecar exists/u)
    assert.throws(() => {
      snapshot('backup', path, target)
    }, /sidecar exists/u)
    assert.equal(existsSync(target), false)
    assert.equal(readFileSync(target + suffix, 'utf8'), 'old')
  }
})

await test('opening SQLite v2 preserves signed JSON rows until retraining writes binary rows', (t) => {
  const { path, open } = database(t)
  const first = openSqlite({ engine, path })
  first.track(interaction('A'), NOW)
  first.track(interaction('B', 1, 'other'), NOW)
  first.train(NOW)
  const expected = first.recommend(query, NOW)
  first.close()
  using db = new DatabaseSync(path)
  const secret = db.prepare('SELECT secret FROM projects').get()?.['secret']
  assert.equal(typeof secret, 'string')
  const hash = signWith(String(secret))
  db.exec(`DROP TABLE model;
  CREATE TABLE model(project TEXT NOT NULL,source TEXT NOT NULL,version INTEGER NOT NULL,
  payload TEXT NOT NULL,checksum TEXT NOT NULL,PRIMARY KEY(project,version,source),
  FOREIGN KEY(project,version) REFERENCES model_catalog(project,version) ON DELETE CASCADE,
  FOREIGN KEY(project,source) REFERENCES items(project,id)) STRICT;
  PRAGMA user_version=2`)
  for (const id of ['A', 'B'])
    db.prepare("INSERT INTO model VALUES('default',?,1,'[]',?)").run(
      id,
      hash('ml1m-row', 1, id, '[]'),
    )
  const store = open('default')
  assert.deepEqual(store.recommend(query, NOW), expected)
  assert.equal(db.prepare('PRAGMA user_version').get()?.['user_version'], 3)
  store.train(NOW)
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM model WHERE typeof(payload)='blob'").get()?.['n'],
    2,
  )
  assert.deepEqual(store.recommend(query, NOW).items, expected.items)
})

await test('the row cache evicts the least recently used rows within its byte budget', () => {
  const cache = new CatalogCache()
  const hash = signWith('eviction')
  const payload = '[["a",1],["b",1],["c",1]]'
  const verified = cache.read(engine, hash, 1, {
    payload,
    checksum: hash('ml1m-catalog', 1, payload),
  })
  const data = ' '.repeat(1500000) + '[]'
  const read = (source: string) =>
    rankModel(engine, hash, {
      version: 1,
      history: [source],
      excluded: [source],
      limit: 1,
      verified,
      records: [{ source, payload: data, checksum: hash('ml1m-row', 1, source, data) }],
    })
  try {
    const first = read('a')
    const second = read('b')
    assert.deepEqual(read('a'), first)
    read('c')
    assert.ok(verified.resident)
    assert.deepEqual([...verified.resident.entries.keys()], ['a', 'c'])
    assert.ok(verified.resident.bytes <= verified.resident.maxBytes)
    assert.deepEqual(read('b'), second)
    assert.deepEqual([...verified.resident.entries.keys()], ['c', 'b'])
  } finally {
    cache.clear()
  }
})

await test('short profiles load 50 recent rows and exclude older interactions', (t) => {
  const { open } = database(t)
  const lengths: number[] = []
  const store = open('short', {
    ...engine,
    profile: 'sports',
    rank(input, prepared) {
      lengths.push(input.history.length)
      return engine.rank(input, prepared)
    },
  })
  for (let i = 0; i < 60; i++) store.track(interaction(String(i), 60 - i), NOW)
  store.track(interaction('eligible', 1, 'other'), NOW)
  store.train(NOW)
  assert.deepEqual(store.recommend(query, NOW).items, ['eligible'])
  assert.deepEqual(lengths, [50])
})

await test('popularity refresh clears expired ranks only in the current project', (t) => {
  const { open } = database(t)
  const first = open('P')
  const second = open('Q')
  for (const store of [first, second]) {
    store.track(interaction('A', 6 * DAY, 'other'), NOW)
    store.track(interaction('A', 6 * DAY + 1, 'other'), NOW)
    store.track(interaction('B', 0, 'other'), NOW)
    store.maintain(NOW)
    assert.deepEqual(store.recommend(query, NOW).items, ['A', 'B'])
  }
  first.maintain(NOW + DAY)
  assert.deepEqual(first.recommend(query, NOW + DAY).items, ['B'])
  assert.deepEqual(second.recommend(query, NOW + DAY).items, ['A', 'B'])
})
