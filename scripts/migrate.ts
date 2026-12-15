/// <reference lib="esnext.array" />
import { existsSync, realpathSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { sql, type SQL } from 'drizzle-orm'
import { openDatabase, type Session } from '../api/network-db.ts'
import { digest, integer, signWith, text } from '../api/policy.ts'
import { readCatalog, readEdges } from '../api/ranking.ts'

// A trusted, standalone backup of the self-hosted server. Snapshot reads stay
// in one transaction from preflight through the last batch.
function checkSnapshot(source: DatabaseSync) {
  source.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
  if (
    source.prepare('PRAGMA encoding').get()?.['encoding'] !== 'UTF-8' ||
    ![2, 3].includes(Number(source.prepare('PRAGMA user_version').get()?.['user_version'])) ||
    source.prepare('PRAGMA integrity_check').get()?.['integrity_check'] !== 'ok' ||
    source.prepare('PRAGMA foreign_key_check').get()
  )
    throw new Error('Invalid snapshot')
  checkProject(source)
}

function checkProject(source: DatabaseSync) {
  const projects = source.prepare('SELECT * FROM projects LIMIT 2').all()
  const project = projects[0]
  // Expired late watches keep a receipt with a NULL item. Their composite
  // foreign key alone cannot guarantee that they belong to this project.
  if (
    projects.length !== 1 ||
    project?.['id'] !== 'default' ||
    source.prepare("SELECT 1 FROM events WHERE project<>'default' LIMIT 1").get()
  )
    throw new Error('Expected one default project')
  const secret = text(project['secret'])
  if (!/^[a-fA-F0-9]{64}$/u.test(secret)) throw new Error('Invalid project')
  checkModel(source, project, signWith(secret))
}

function checkModel(
  source: DatabaseSync,
  project: Record<string, unknown>,
  hash: ReturnType<typeof signWith>,
) {
  const version = integer(project['version'])
  const books = source.prepare('SELECT * FROM model_catalog LIMIT 2').all()
  const book = books[0]
  if (project['trained_at'] === null) {
    if (book || source.prepare('SELECT 1 FROM model LIMIT 1').get())
      throw new Error('Unexpected stored model')
    return
  }
  if (!book || books.length !== 1 || book['version'] !== version || project['personalized'] !== 1)
    throw new Error('Missing active model')
  const { frequencies, catalog } = readCatalog(hash, version, {
    payload: text(book['payload']),
    checksum: text(book['checksum']),
  })
  checkRows(source, hash, version, frequencies, catalog)
}

function checkRows(
  source: DatabaseSync,
  hash: ReturnType<typeof signWith>,
  version: number,
  frequencies: Map<string, number>,
  catalog: [string, number][],
) {
  const missing = new Set(frequencies.keys())
  for (const row of source.prepare('SELECT * FROM model').iterate()) {
    const item = text(row['source'])
    if (!missing.delete(item) || row['version'] !== version) throw new Error('Unexpected model row')
    readEdges(
      hash,
      version,
      {
        source: item,
        payload: row['payload'] instanceof Uint8Array ? row['payload'] : text(row['payload']),
        checksum: text(row['checksum']),
      },
      frequencies,
      catalog,
    )
  }
  if (missing.size) throw new Error('Incomplete model')
}

// Only the project ID changes representation. The original project secret keeps
// event identities, viewer deletions, retry keys and model signatures valid.
const project = digest('default')
const tables = {
  projects:
    'SELECT ? AS id,secret,revision,personalized,trained_revision,trained_at,version FROM projects',
  // SQLite stores ascending ranks. Network stores sort descending. Preserve
  // the last published order until maintenance refreshes actual counts.
  items: `SELECT ? AS project,CAST(id AS BLOB) AS id,tie,blocked,seed,
    (SELECT max(popular) FROM items)+1-popular AS popular FROM items`,
  events: `SELECT ? AS project,key AS event_key,fingerprint,received,CAST(event AS BLOB) AS event_id,
    user AS viewer,CAST(item AS BLOB) AS item,watched FROM events`,
  usage: 'SELECT ? AS project,month AS period,events,recommendations FROM usage',
  receipts:
    'SELECT ? AS project,key AS request_key,user AS viewer,requested,received FROM receipts',
  deletions: 'SELECT ? AS project,user AS viewer,expires FROM deletions',
  catalog:
    'SELECT ? AS project,version,CAST(payload AS BLOB) AS payload,checksum FROM model_catalog',
  model: `SELECT ? AS project,CAST(source AS BLOB) AS source,
    CAST(payload AS BLOB) AS payload,checksum FROM model`,
}

function* batches(source: DatabaseSync, query: string) {
  const statement = source.prepare(query)
  const columns = sql.join(
    statement.columns().map(({ name }) => sql.identifier(name)),
    sql`,`,
  )
  let bytes = 0
  let rows: SQL[] = []
  for (const row of statement.iterate(project)) {
    const values = Object.values(row).map((value) =>
      value instanceof Uint8Array ? Buffer.from(value) : value,
    )
    const size = values.reduce<number>(
      (sum, value) => sum + (Buffer.isBuffer(value) ? value.length : 64),
      0,
    )
    if (rows.length && (rows.length === 500 || bytes + size > 1024 * 1024)) {
      yield { columns, rows }
      rows = []
      bytes = 0
    }
    rows.push(
      sql`(${sql.join(
        values.map((value) => sql`${value}`),
        sql`,`,
      )})`,
    )
    bytes += size
  }
  if (rows.length) yield { columns, rows }
}

class Occupied extends Error {}

async function copy(source: DatabaseSync, tx: Session) {
  const existing = await tx.execute(sql`SELECT 1 FROM reco_projects LIMIT 1`, 'objects')
  if (existing.length) throw new Occupied()
  // Strict INSERT of the project first also arbitrates concurrent starters.
  await Array.fromAsync(Object.entries(tables), async ([name, query]) => {
    const table = sql.identifier('reco_' + name)
    let total = 0
    await Array.fromAsync(batches(source, query), async ({ columns, rows }) => {
      await tx.execute(sql`INSERT INTO ${table} (${columns}) VALUES ${sql.join(rows, sql`,`)}`)
      total += rows.length
    })
    const [saved] = await tx.execute(sql`SELECT COUNT(*) AS n FROM ${table}`, 'objects')
    if (Number(saved?.['n']) !== total) throw new Error('Incomplete transfer')
  })
}

async function migrate(file: string, url: string) {
  const path = realpathSync(file)
  if (['-wal', '-shm', '-journal'].some((suffix) => existsSync(path + suffix)))
    throw new Error('Expected a standalone snapshot')
  // Opening a WAL database even read-only can create -wal and -shm files.
  // SQLite's header at offsets 18 and 19 records the write and read formats.
  await using fileHandle = await open(path, 'r')
  const format = Buffer.alloc(2)
  await fileHandle.read(format, 0, 2, 18)
  if (format[0] !== 1 || format[1] !== 1) throw new Error('Expected a standalone snapshot')
  using source = new DatabaseSync(path, { readOnly: true })
  checkSnapshot(source)
  try {
    const { db, close } = await openDatabase(url)
    try {
      await db.transaction((tx) => copy(source, tx))
    } finally {
      await close()
    }
  } catch (error) {
    // Driver errors can include credentials, private parameters and model data.
    process.exitCode = 1
    process.stderr.write(
      error instanceof Occupied
        ? 'Destination already contains a project. Use an empty database.\n'
        : 'Transfer failed. Check DATABASE_URL, schema permissions and destination state before retrying.\n',
    )
    return
  }
  process.stdout.write(
    'Transferred one project. Verify the destination before switching traffic.\n',
  )
}

const [file] = process.argv.slice(2)
const url = process.env['DATABASE_URL']
if (!file || process.argv.length !== 3) {
  process.exitCode = 1
  process.stderr.write('Usage: node scripts/migrate.ts SNAPSHOT\n')
} else if (!url) {
  process.exitCode = 1
  process.stderr.write('Set DATABASE_URL for the empty destination.\n')
} else {
  try {
    await migrate(file, url)
  } catch {
    process.exitCode = 1
    process.stderr.write(
      'Expected a valid standalone SQLite v2 or v3 snapshot with one default project.\n',
    )
  }
}
