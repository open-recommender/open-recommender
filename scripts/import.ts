import { createHash } from 'node:crypto'
import { RETENTION, type InteractionEvent } from '../api/store.ts'
import { OpenRecommender } from '../sdk/index.ts'
import { events, InputError } from './events.ts'

type Row = InteractionEvent & { position: number }

function checkRow(row: Row, previous: Row | undefined, now: number) {
  const { position, userId, itemId, occurredAt } = row
  if (occurredAt <= now - RETENTION || occurredAt > now + 300_000)
    throw new InputError(`Timestamp outside retention at line ${position}`)
  if (
    previous &&
    (previous.userId !== userId || previous.itemId !== itemId || previous.occurredAt !== occurredAt)
  )
    throw new InputError(`Conflicting event at lines ${previous.position} and ${position}`)
}

// Send only the rows we validated, even if the source changes during upload.
async function prepare(file: string, start: number, expected?: string) {
  const seen = new Map<string, Row>()
  const rows: Row[] = []
  const hash = createHash('sha256')
  const now = Date.now()
  let count = 0
  for await (const event of events(file, hash)) {
    const { position, eventId } = event
    const previous = seen.get(eventId)
    checkRow(event, previous, now)
    if (position >= start) count++
    if (previous && previous.position >= start) continue
    seen.set(eventId, event)
    if (seen.size > 100_000)
      throw new InputError('Split the file into batches of at most 100,000 distinct event IDs')
    if (position >= start) rows.push(event)
  }
  if (!count) throw new InputError('No events at the requested start line')
  const digest = hash.digest('hex')
  if (expected !== undefined && expected !== digest)
    throw new InputError('File checksum mismatch. Resume with the original file.')
  return { rows, count, digest }
}

async function adminRequest(baseUrl: string, key: string, action: 'status' | 'train') {
  const result = await fetch(`${baseUrl.replace(/\/$/u, '')}/admin/${action}`, {
    method: action === 'status' ? 'GET' : 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(60_000),
  })
  if (!result.ok) throw new Error(`Admin ${action} failed (${result.status})`)
}

async function* upload(client: OpenRecommender, rows: Row[], digest: string) {
  for (const { position, userId, itemId, eventId, occurredAt } of rows) {
    try {
      yield client.track(userId, itemId, {
        eventId,
        occurredAt: new Date(occurredAt).toISOString(),
      })
    } catch (error) {
      process.stderr.write(
        `Resume at line ${position} with the original file. Append arguments ${position} ${digest}\n`,
      )
      throw error
    }
  }
}

const [file, line = '1', expected] = process.argv.slice(2)
const start = Number(line)
const token = /^[a-z0-9._~+/-]+=*$/i
const {
  API_KEY: apiKey,
  ADMIN_KEY: admin,
  BASE_URL: baseUrl = 'http://127.0.0.1:8787',
  TRAIN,
} = process.env
if (
  !file ||
  !apiKey ||
  !token.test(apiKey) ||
  !/^[1-9]\d*$/u.test(line) ||
  !Number.isSafeInteger(start) ||
  process.argv.length > 5
)
  throw new Error(
    'Set API_KEY and pass a JSONL path or -, optional one-based resume line and SHA-256',
  )
const trainingKey = TRAIN === '1' ? admin : undefined
if (TRAIN === '1' && (!trainingKey || !token.test(trainingKey) || trainingKey === apiKey))
  throw new Error('Set a separate ADMIN_KEY for training')

const client = new OpenRecommender({ apiKey, baseUrl })
const { rows, count, digest } = await prepare(file, start, expected)
if (trainingKey) await adminRequest(baseUrl, trainingKey, 'status')
let inserted = 0
for await (const result of upload(client, rows, digest)) {
  if (!result.duplicate) inserted++
}
process.stdout.write(`${inserted} new events, ${count - inserted} duplicates.\n`)
if (trainingKey) {
  await adminRequest(baseUrl, trainingKey, 'train')
  process.stdout.write('Training completed.\n')
}
