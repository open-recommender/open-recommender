import { loadEngine, type Engine, type Row } from '../../../runtime/engine.ts'
import { readSnapshot } from './snapshot.ts'

export interface Video {
  id: string
  title: string
  seconds: number
}

export interface DemoData {
  catalog: Map<string, Video>
  links: Map<string, { target: string; score: number; viewers?: number }[]>
  weights: number[][]
  starters: string[]
}

export async function loadDemo(snapshot: boolean, engineUrl: string) {
  const [wasm, data] = await Promise.all([
    resource(engineUrl).then((response) => response.arrayBuffer()),
    snapshot
      ? resource('/demo.json').then(async (response) => readSnapshot(await response.json()))
      : undefined,
  ])
  const engine = loadEngine(wasm)
  return { engine, data: data ?? example(engine) }
}

async function resource(path: string) {
  const response = await fetch(path)
  if (!response.ok) throw new Error(`Unable to read ${path}`)
  return response
}

// Small fictional catalog for builds that omit the separately licensed aggregate.
export function example(engine: Engine): DemoData {
  const videos: [string, number][] = [
    ['Night market', 50],
    ['First snow', 12],
    ['City garden', 24],
    ['Rock climbing', 32],
    ['Fresh pasta', 18],
    ['Alpine train', 42],
    ['Seedlings', 25],
    ['Mountain run', 22],
    ['Bread making', 15],
    ['Harbor walk', 35],
    ['Sunflowers', 16],
    ['Trail guide', 44],
    ['Coffee break', 46],
    ['Coast road', 33],
    ['Wild bees', 13],
    ['Ice skating', 27],
  ]
  const paths = [
    [1, 5, 9, 13],
    [2, 6, 10, 14],
    [3, 7, 11, 15],
    [4, 8, 12, 16],
    [5, 1, 4, 3],
    [1, 2, 6],
    [3, 5, 2],
    [4, 12],
  ]
  const histories = paths.map((path) => path.map(String))
  const views = histories.flat()
  const count = (id: string) => views.filter((v) => v === id).length
  const catalog = new Map(
    videos
      .map(([title, seconds], i): [string, Video] => {
        const id = String(i + 1)
        return [id, { id, title, seconds }]
      })
      .toSorted(([a], [b]) => count(b) - count(a)),
  )
  const { rows } = engine.train({ histories, minSupport: 1, width: 100 })
  const links: DemoData['links'] = new Map()
  for (const [from, list] of rows)
    links.set(
      from,
      list.map(([target, score]) => ({ target, score })),
    )
  return { catalog, links, weights: [], starters: ['1', '2', '3', '4', '5', '6', '7', '8'] }
}

export function video(data: DemoData, id: string) {
  const entry = data.catalog.get(id)
  if (!entry) throw new Error('Unknown demo video')
  return entry
}

export function picks(data: DemoData, watched: string[], page: number) {
  const seen = new Set(watched)
  const candidates = [...new Set([...data.starters, ...data.links.keys()])].filter(
    (id) => !seen.has(id),
  )
  if (!candidates.length) return []
  const start = (page * 4) % candidates.length
  const ordered = [...candidates.slice(start), ...candidates.slice(0, start)]
  const topics = new Set<string>()
  const options: Video[] = []
  for (const id of ordered) {
    const item = video(data, id)
    if (topics.has(item.title)) continue
    topics.add(item.title)
    options.push(item)
    if (options.length === 4) break
  }
  return options
}

interface Reason {
  from: Video
  contribution: number
  viewers: number | undefined
}

function reasons(data: DemoData, history: string[]) {
  const strongest = new Map<string, Reason>()
  const weights = data.weights[history.length]
  for (const [index, id] of history.toReversed().entries()) {
    for (const { target, score, viewers } of data.links.get(id) ?? []) {
      const contribution = score * (weights?.[index] ?? 1)
      if ((strongest.get(target)?.contribution ?? 0) < contribution) {
        strongest.set(target, { from: video(data, id), contribution, viewers })
      }
    }
  }
  return strongest
}

export function recommend(engine: Engine, data: DemoData, watched: string[]) {
  const history = watched.slice(-20)
  const seen = new Set(watched)
  const popular = [...data.catalog.keys()].filter((id) => !seen.has(id))
  const rows: Row[] = [...new Set(history)].map((id) => [
    id,
    (data.links.get(id) ?? []).map(({ target, score }) => [target, score]),
  ])
  const { items, strategy } = engine.rank({
    history,
    rows,
    excluded: watched,
    popular: popular.slice(0, 10),
    seed: [],
    limit: 10,
  })
  const evidence = reasons(data, history)
  const results = items.map((id) => ({
    item: video(data, id),
    popularRank: popular.indexOf(id) + 1,
    reason: evidence.get(id),
  }))
  const different = results.filter((row) => row.popularRank > 10).length
  return { strategy, results, different }
}
