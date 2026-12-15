import { baseline_keys } from '../engine/dist/engine.js'
import { DAY, RETENTION, type InteractionEvent } from '../api/store.ts'
import { paired } from './paired.ts'

type Counts = Map<string, number>
const methods = ['week', 'day', 'last'] as const
type Method = (typeof methods)[number]

export function chronological(a: InteractionEvent, b: InteractionEvent) {
  return (
    a.occurredAt - b.occurredAt || Buffer.compare(Buffer.from(a.eventId), Buffer.from(b.eventId))
  )
}

export function credit(items: string[], target: string) {
  const rank = items.indexOf(target)
  return rank < 0 ? 0 : 1 / Math.log2(rank + 2)
}

function count(counts: Counts, item: string) {
  counts.set(item, (counts.get(item) ?? 0) + 1)
}

function tieKeys(catalog: Set<string>, week: Counts, transitions: boolean) {
  const ids = transitions ? [...catalog] : [...week.keys()]
  const bytes = baseline_keys(JSON.stringify(ids))
  if (bytes.length !== ids.length * 32) throw new Error('Invalid baseline tie keys')
  const keys = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ties = new Map<string, Buffer>()
  for (const [i, id] of ids.entries()) ties.set(id, keys.subarray(i * 32, (i + 1) * 32))
  return ties
}

function ordered(counts: Counts, ties: Map<string, Buffer>) {
  if (counts.size < 2) return [...counts.keys()]
  return Array.from(counts, ([item, n]) => {
    const tie = ties.get(item)
    if (!tie) throw new Error('Missing tie key')
    return { item, n, tie, prefix: tie.readUInt32BE() }
  })
    .toSorted((a, b) => b.n - a.n || a.prefix - b.prefix || Buffer.compare(a.tie, b.tie))
    .map(({ item }) => item)
}

function top(seen: Set<string>, ...lists: string[][]) {
  const items = new Set<string>()
  for (const list of lists) {
    for (const item of list) {
      if (!seen.has(item)) items.add(item)
      if (items.size === 10) return [...items]
    }
  }
  return [...items]
}

type Timelines = Map<string, InteractionEvent[]>

function fit(timelines: Timelines, cutoff: number, transitions = true) {
  const week = new Map<string, number>()
  const day = new Map<string, number>()
  const next = new Map<string, Counts>()
  const catalog = new Set<string>()
  const users = new Map<string, { seen: Set<string>; last: string }>()
  for (const [user, events] of timelines) {
    const seen = new Set<string>()
    let last: string | undefined
    for (const event of events) {
      if (event.occurredAt >= cutoff) break
      if (event.occurredAt <= cutoff - RETENTION) continue
      const item = event.itemId
      catalog.add(item)
      seen.add(item)
      if (event.occurredAt > cutoff - 7 * DAY) count(week, item)
      if (event.occurredAt > cutoff - DAY) count(day, item)
      if (transitions && last !== undefined) {
        const edge = next.get(last) ?? new Map<string, number>()
        count(edge, item)
        next.set(last, edge)
      }
      last = item
    }
    if (last !== undefined) users.set(user, { seen, last })
  }
  const ties = tieKeys(catalog, week, transitions)
  const weekly = ordered(week, ties)
  const daily = ordered(day, ties)
  const successors = new Map(Array.from(next, ([item, counts]) => [item, ordered(counts, ties)]))
  function rank(user: string, method: Method) {
    const history = users.get(user)
    if (!history) throw new Error('Missing baseline history')
    if (method === 'last') return top(history.seen, successors.get(history.last) ?? [], weekly)
    return top(history.seen, method === 'day' ? daily : weekly)
  }
  return { catalog, users, rank }
}

function choose(timelines: Timelines, from: number) {
  const { catalog, users, rank } = fit(timelines, from)
  let eligible = 0
  const scores = { week: 0, day: 0, last: 0 }
  for (const [user, timeline] of timelines) {
    const history = users.get(user)
    const target = timeline.find((event) => event.occurredAt >= from)?.itemId
    if (!history || !target || !catalog.has(target) || history.seen.has(target)) continue
    eligible++
    for (const method of methods) scores[method] += credit(rank(user, method), target)
  }
  const best = methods.reduce((a, b) => (scores[b] > scores[a] ? b : a))
  return {
    from: new Date(from).toISOString(),
    eligible,
    ndcgAt10: {
      week: eligible ? scores.week / eligible : null,
      day: eligible ? scores.day / eligible : null,
      last: eligible ? scores.last / eligible : null,
    },
    selected: eligible ? best : null,
  }
}

type Predictions = Map<string, { target: string; eventCount: number; score: number }>

function compareSelected(
  timelines: Timelines,
  cutoff: number,
  selected: Method,
  scores: Predictions,
) {
  const { rank, catalog } = fit(timelines, cutoff, selected === 'last')
  const exposed = new Set<string>()
  let hits = 0
  let total = 0
  let empty = 0
  const pairs = Array.from(scores, ([user, { target, score, eventCount }]) => {
    const items = rank(user, selected)
    for (const item of items) exposed.add(item)
    const baseline = credit(items, target)
    if (baseline > 0) hits++
    if (!items.length) empty++
    total += baseline
    return { eventCount, popular: baseline, pctm: score }
  })
  const comparison = paired(pairs)
  const { relativeGain, difference95 } = comparison
  const lower = difference95?.[0]
  return {
    hits,
    hitAt10: hits / scores.size,
    ndcgAt10: total / scores.size,
    coverageAt10: exposed.size / catalog.size,
    empty,
    paired: comparison,
    passes: relativeGain === null || lower === undefined ? null : relativeGain >= 0.05 && lower > 0,
  }
}

// Only pre-cutoff events enter selection. Final targets are used after the choice is fixed.
export function validate(
  rows: InteractionEvent[],
  from: number,
  cutoff: number,
  scores: Predictions,
) {
  const grouped = Map.groupBy(rows, (event) => event.userId)
  // Keep summation and tie resolution independent of input file order.
  const users = Array.from(grouped, ([id, timeline]) => ({ id, timeline, key: Buffer.from(id) }))
  const timelines: Timelines = new Map()
  for (const { id, timeline } of users.toSorted((a, b) => Buffer.compare(a.key, b.key))) {
    timelines.set(id, timeline.toSorted(chronological))
  }
  const selection = choose(timelines, from)
  return {
    ...selection,
    test:
      selection.selected && scores.size
        ? compareSelected(timelines, cutoff, selection.selected, scores)
        : null,
  }
}
