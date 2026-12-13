import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { timestamp } from '../api/input.ts'
import { openSqlite } from '../api/sqlite.ts'
import { RETENTION, type Recommendation, type WatchEvent } from '../api/store.ts'
import { loadEngine } from '../runtime/engine.ts'
import { events, InputError } from './events.ts'
import { byHistory, paired } from './paired.ts'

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
  const histories = new Map<string, { items: Set<string>; watches: number }>()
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
    const history = histories.get(userId) ?? { items: new Set<string>(), watches: 0 }
    history.items.add(itemId)
    history.watches++
    histories.set(userId, history)
  }
  return { catalog, histories, first, trainingEvents, duplicates, outsideRetention }
}

function targets(data: Awaited<ReturnType<typeof split>>) {
  const excluded = { coldUser: 0, unknownItem: 0, repeat: 0 }
  let outsideCatalog = 0
  const requests = []
  // Stable viewer order makes the paired resampling independent of file order.
  for (const event of [...data.first.values()].toSorted((a, b) =>
    Buffer.compare(Buffer.from(a.userId), Buffer.from(b.userId)),
  )) {
    const history = data.histories.get(event.userId)
    const known = data.catalog.has(event.itemId)
    if (!known) outsideCatalog++
    let eligibleWatches = 0
    if (!history) excluded.coldUser++
    else if (!known) excluded.unknownItem++
    else if (history.items.has(event.itemId)) excluded.repeat++
    else eligibleWatches = history.watches
    requests.push({ event, eligibleWatches })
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
  const scores = new Map<string, { watches: number; score: number }>()
  for (const { event, eligibleWatches } of requests) {
    const result = store.recommend({ userId: event.userId, key: undefined, limit: 10 }, cutoff)
    const index = result.items.indexOf(event.itemId)
    const score = index < 0 ? 0 : 1 / Math.log2(index + 2)
    all.add(result, score)
    if (eligibleWatches) {
      eligible.add(result, score)
      scores.set(event.userId, { watches: eligibleWatches, score })
    }
  }
  return { all: all.report(itemCount), eligible: eligible.report(itemCount), scores }
}

async function compare(file: string, cutoff: number) {
  const engine = loadEngine(readFileSync(new URL('../engine/dist/engine_bg.wasm', import.meta.url)))
  const store = openSqlite({ engine, path: ':memory:' })
  try {
    const data = await split(store, file, cutoff)
    const { requests, excluded, outsideCatalog } = targets(data)
    store.maintain(cutoff)
    const popular = evaluate(store, cutoff, requests, data.catalog.size)
    const { modelVersion } = store.train(cutoff)
    const pctm = evaluate(store, cutoff, requests, data.catalog.size)
    const pairs = Array.from(popular.scores, ([user, { watches, score }]) => {
      const prediction = pctm.scores.get(user)
      if (!prediction) throw new Error('Missing paired prediction')
      return { watches, popular: score, pctm: prediction.score }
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
    throw new InputError('Usage: pnpm compare <events.jsonl|-> <cutoff>')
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
