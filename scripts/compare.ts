import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { timestamp } from '../api/input.ts'
import { openSqlite } from '../api/sqlite.ts'
import { RETENTION, type InteractionEvent, type Recommendation } from '../api/store.ts'
import { loadEngine } from '../runtime/engine.ts'
import { chronological, credit, validate } from './baselines.ts'
import { events, InputError } from './events.ts'
import { byHistory, paired } from './paired.ts'

type LocalStore = ReturnType<typeof openSqlite>

function rememberFirst(first: Map<string, InteractionEvent>, event: InteractionEvent) {
  const previous = first.get(event.userId)
  if (!previous || chronological(event, previous) < 0) first.set(event.userId, event)
}

function duplicate(seen: Map<string, string>, event: InteractionEvent, position: number) {
  const payload = JSON.stringify([event.userId, event.itemId, event.occurredAt])
  const hash = createHash('sha256').update(payload).digest('base64')
  const previous = seen.get(event.eventId)
  if (previous && previous !== hash) throw new InputError(`Conflicting event at line ${position}`)
  seen.set(event.eventId, hash)
  return previous !== undefined
}

async function split(store: LocalStore, file: string, cutoff: number, from?: number) {
  const rows: InteractionEvent[] = []
  const catalog = new Set<string>()
  const histories = new Map<string, { items: Set<string>; eventCount: number }>()
  const first = new Map<string, InteractionEvent>()
  const seen = new Map<string, string>()
  let duplicates = 0
  let outsideRetention = 0
  let trainingEvents = 0
  for await (const event of events(file)) {
    const outside = event.occurredAt <= cutoff - RETENTION
    if (outside) outsideRetention++
    if (event.occurredAt <= (from ?? cutoff) - RETENTION) continue
    if (duplicate(seen, event, event.position)) {
      if (!outside) duplicates++
      continue
    }
    if (event.occurredAt >= cutoff) {
      rememberFirst(first, event)
      continue
    }
    if (from !== undefined) rows.push(event)
    if (outside) continue
    const { userId, itemId } = event
    store.track(event, cutoff)
    trainingEvents++
    catalog.add(itemId)
    const history = histories.get(userId) ?? { items: new Set<string>(), eventCount: 0 }
    history.items.add(itemId)
    history.eventCount++
    histories.set(userId, history)
  }
  return { rows, catalog, histories, first, trainingEvents, duplicates, outsideRetention }
}

function targets(data: Awaited<ReturnType<typeof split>>) {
  const excluded = { coldUser: 0, unknownItem: 0, repeat: 0 }
  let outsideCatalog = 0
  const requests = []
  // Stable user order makes the paired resampling independent of file order.
  for (const event of [...data.first.values()].toSorted((a, b) =>
    Buffer.compare(Buffer.from(a.userId), Buffer.from(b.userId)),
  )) {
    const history = data.histories.get(event.userId)
    const known = data.catalog.has(event.itemId)
    if (!known) outsideCatalog++
    let eligibleEvents = 0
    if (!history) excluded.coldUser++
    else if (!known) excluded.unknownItem++
    else if (history.items.has(event.itemId)) excluded.repeat++
    else eligibleEvents = history.eventCount
    requests.push({ event, eligibleEvents })
  }
  return { requests, excluded, outsideCatalog }
}

class Metrics {
  users = 0
  hits = 0
  personalized = 0
  fromPopularity = 0
  empty = 0
  dcg = 0
  exposed = new Set<string>()

  add({ items, strategy }: Recommendation, score: number) {
    this.users++
    if (strategy === 'personalized') this.personalized++
    if (strategy === 'popular') this.fromPopularity++
    if (!items.length) this.empty++
    for (const item of items) this.exposed.add(item)
    if (score > 0) this.hits++
    this.dcg += score
  }

  report(items: number) {
    return {
      hits: this.hits,
      personalized: this.personalized,
      fromPopularity: this.fromPopularity,
      empty: this.empty,
      hitAt10: this.users ? this.hits / this.users : null,
      ndcgAt10: this.users ? this.dcg / this.users : null,
      coverageAt10: this.users && items ? this.exposed.size / items : null,
    }
  }
}

function evaluate(
  store: LocalStore,
  cutoff: number,
  requests: ReturnType<typeof targets>['requests'],
  itemCount: number,
) {
  const all = new Metrics()
  const eligible = new Metrics()
  const scores = new Map<string, { target: string; eventCount: number; score: number }>()
  for (const { event, eligibleEvents } of requests) {
    const result = store.recommend({ userId: event.userId, key: undefined, limit: 10 }, cutoff)
    const score = credit(result.items, event.itemId)
    all.add(result, score)
    if (eligibleEvents) {
      eligible.add(result, score)
      scores.set(event.userId, { target: event.itemId, eventCount: eligibleEvents, score })
    }
  }
  return { all: all.report(itemCount), eligible: eligible.report(itemCount), scores }
}

async function compare(file: string, cutoff: number, from?: number) {
  const engine = loadEngine(readFileSync(new URL('../engine/dist/engine_bg.wasm', import.meta.url)))
  const store = openSqlite({ engine, path: ':memory:' })
  try {
    const data = await split(store, file, cutoff, from)
    const { requests, excluded, outsideCatalog } = targets(data)
    store.maintain(cutoff)
    const popular = evaluate(store, cutoff, requests, data.catalog.size)
    const { modelVersion } = store.train(cutoff)
    const pctm = evaluate(store, cutoff, requests, data.catalog.size)
    const pairs = Array.from(popular.scores, ([user, { eventCount, score }]) => {
      const prediction = pctm.scores.get(user)
      if (!prediction) throw new Error('Missing paired prediction')
      return { eventCount, popular: score, pctm: prediction.score }
    })
    return {
      cutoff: new Date(cutoff).toISOString(),
      training: {
        events: data.trainingEvents,
        users: data.histories.size,
        items: data.catalog.size,
      },
      ignored: { duplicates: data.duplicates, outsideRetention: data.outsideRetention },
      evaluation: { users: requests.length, eligible: pairs.length, excluded, outsideCatalog },
      modelAvailable: modelVersion !== null,
      popular: popular.eligible,
      pctm: pctm.eligible,
      paired: paired(pairs),
      history: byHistory(pairs),
      allRequests: { users: requests.length, popular: popular.all, pctm: pctm.all },
      validation: from === undefined ? undefined : validate(data.rows, from, cutoff, pctm.scores),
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
  const [file, time, flag, start] = process.argv.slice(2)
  if (
    !file ||
    !time ||
    (flag !== undefined && (flag !== '--validate-from' || !start || process.argv.length !== 6))
  )
    throw new InputError('Usage: pnpm compare <events.jsonl|-> <cutoff> [--validate-from <start>]')
  const cutoff = parseCutoff(time)
  const from = start === undefined ? undefined : parseCutoff(start)
  if (from !== undefined && from >= cutoff)
    throw new InputError('Validation must start before the cutoff')
  const report = await compare(file, cutoff, from)
  process.stdout.write(JSON.stringify(report, null, 2) + '\n')
} catch (error) {
  const reason =
    error instanceof InputError
      ? error.message
      : 'Comparison failed. Check the input file and build the engine.'
  process.stderr.write(reason + '\n')
  process.exitCode = 1
}
