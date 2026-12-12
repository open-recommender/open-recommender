import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { timestamp } from '../api/input.ts'
import { openSqlite } from '../api/sqlite.ts'
import { RETENTION, type WatchEvent } from '../api/store.ts'
import { loadEngine } from '../runtime/engine.ts'
import { events, InputError } from './events.ts'

type LocalStore = ReturnType<typeof openSqlite>

function precedes(event: WatchEvent, other: WatchEvent) {
  return (
    event.watchedAt < other.watchedAt ||
    (event.watchedAt === other.watchedAt &&
      Buffer.compare(Buffer.from(event.eventId), Buffer.from(other.eventId)) < 0)
  )
}

function duplicate(seen: Map<string, string>, event: WatchEvent, position: number) {
  const payload = JSON.stringify([event.userId, event.itemId, event.watchedAt])
  const hash = createHash('sha256').update(payload).digest('base64')
  const previous = seen.get(event.eventId)
  if (previous && previous !== hash) throw new InputError(`Conflicting event at line ${position}`)
  seen.set(event.eventId, hash)
  return previous !== undefined
}

async function split(store: LocalStore, file: string, cutoff: number) {
  const catalog = new Set<string>()
  const histories = new Map<string, Set<string>>()
  const first = new Map<string, WatchEvent>()
  const seen = new Map<string, string>()
  let duplicates = 0
  let outsideRetention = 0
  let trainingEvents = 0
  for await (const event of events(file)) {
    if (event.watchedAt <= cutoff - RETENTION) {
      outsideRetention++
      continue
    }
    if (duplicate(seen, event, event.position)) {
      duplicates++
      continue
    }
    const { userId, itemId } = event
    if (event.watchedAt >= cutoff) {
      const previous = first.get(userId)
      if (!previous || precedes(event, previous)) first.set(userId, event)
      continue
    }
    store.track(event, cutoff)
    trainingEvents++
    catalog.add(itemId)
    const history = histories.get(userId) ?? new Set<string>()
    history.add(itemId)
    histories.set(userId, history)
  }
  return { catalog, histories, first, trainingEvents, duplicates, outsideRetention }
}

function targets(data: Awaited<ReturnType<typeof split>>) {
  const excluded = { coldUser: 0, unknownItem: 0, repeat: 0 }
  const eligible: WatchEvent[] = []
  // Never replace an ineligible first target with a later watch.
  for (const event of data.first.values()) {
    const history = data.histories.get(event.userId)
    if (!history) excluded.coldUser++
    else if (!data.catalog.has(event.itemId)) excluded.unknownItem++
    else if (history.has(event.itemId)) excluded.repeat++
    else eligible.push(event)
  }
  return { excluded, eligible }
}

function evaluate(store: LocalStore, cutoff: number, eligible: WatchEvent[], itemCount: number) {
  const exposed = new Set<string>()
  let hits = 0
  let dcg = 0
  let personalized = 0
  for (const { userId, itemId } of eligible) {
    const { items, strategy } = store.recommend({ userId, key: undefined, limit: 10 }, cutoff)
    if (strategy === 'personalized') personalized++
    for (const id of items) exposed.add(id)
    const index = items.indexOf(itemId)
    if (index < 0) continue
    hits++
    dcg += 1 / Math.log2(index + 2)
  }
  return {
    hits,
    personalized,
    hitAt10: eligible.length ? hits / eligible.length : null,
    ndcgAt10: eligible.length ? dcg / eligible.length : null,
    coverageAt10: eligible.length ? exposed.size / itemCount : null,
  }
}

async function compare(file: string, cutoff: number) {
  const engine = loadEngine(readFileSync(new URL('../engine/dist/engine_bg.wasm', import.meta.url)))
  const store = openSqlite({ engine, path: ':memory:' })
  try {
    const data = await split(store, file, cutoff)
    const { eligible, excluded } = targets(data)
    store.maintain(cutoff)
    const popular = evaluate(store, cutoff, eligible, data.catalog.size)
    const { modelVersion } = store.train(cutoff)
    const pctm = evaluate(store, cutoff, eligible, data.catalog.size)
    return {
      cutoff: new Date(cutoff).toISOString(),
      training: {
        events: data.trainingEvents,
        users: data.histories.size,
        items: data.catalog.size,
      },
      ignored: { duplicates: data.duplicates, outsideRetention: data.outsideRetention },
      evaluation: { users: data.first.size, eligible: eligible.length, excluded },
      modelAvailable: modelVersion !== null,
      popular,
      pctm,
    }
  } finally {
    store.close()
  }
}

function parseCutoff(value: string) {
  try {
    return timestamp(value)
  } catch {
    throw new InputError('Expected an RFC 3339 cutoff with a timezone')
  }
}

try {
  const [file, cutoff] = process.argv.slice(2)
  if (!file || !cutoff || process.argv.length !== 4)
    throw new InputError('Usage: pnpm compare <events.jsonl> <cutoff>')
  const report = await compare(file, parseCutoff(cutoff))
  process.stdout.write(JSON.stringify(report, null, 2) + '\n')
} catch (error) {
  const reason =
    error instanceof InputError
      ? error.message
      : 'Comparison failed. Check the input file and build the engine.'
  process.stderr.write(reason + '\n')
  process.exitCode = 1
}
