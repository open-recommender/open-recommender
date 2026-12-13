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
  pctm?: { profile: 'ml1m'; catalog: [string, number][] }
  weights: number[][]
  starters: string[]
}

export async function loadDemo(snapshot: boolean, engineUrl: string, ko: boolean) {
  const [wasm, data] = await Promise.all([
    resource(engineUrl).then((response) => response.arrayBuffer()),
    snapshot
      ? resource('/demo.json').then(async (response) => readSnapshot(await response.json(), ko))
      : undefined,
  ])
  const engine = loadEngine(wasm)
  return { engine, data: data ?? example(engine, ko) }
}

async function resource(path: string) {
  const response = await fetch(path)
  if (!response.ok) throw new Error(`Unable to read ${path}`)
  return response
}

// Small fictional catalog for builds that omit the separately licensed aggregate.
export function exampleCatalog(ko: boolean) {
  const videos: [string, string, number][] = [
    ['Night market', '야시장', 50],
    ['First snow', '첫눈', 12],
    ['City garden', '도시 정원', 24],
    ['Rock climbing', '암벽 등반', 32],
    ['Fresh pasta', '생면 파스타', 18],
    ['Alpine train', '알프스 기차', 42],
    ['Seedlings', '새싹 키우기', 25],
    ['Mountain run', '산길 달리기', 22],
    ['Bread making', '빵 만들기', 15],
    ['Harbor walk', '항구 산책', 35],
    ['Sunflowers', '해바라기', 16],
    ['Trail guide', '등산로 안내', 44],
    ['Coffee break', '커피 한 잔', 46],
    ['Coast road', '해안 도로', 33],
    ['Wild bees', '야생 벌', 13],
    ['Ice skating', '스케이트', 27],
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
      .map(([title, korean, seconds], i): [string, Video] => {
        const id = String(i + 1)
        return [id, { id, title: ko ? korean : title, seconds }]
      })
      .toSorted(([a], [b]) => count(b) - count(a)),
  )
  return { catalog, histories, count }
}

export function example(engine: Engine, ko = false): DemoData {
  const { catalog, histories, count } = exampleCatalog(ko)
  const { rows } = engine.train({ histories, minSupport: 1, width: 0, profile: 'ml1m' })
  const links: DemoData['links'] = new Map()
  for (const [from, list] of rows)
    links.set(
      from,
      list.map(([target, score]) => ({ target, score })),
    )
  return {
    catalog,
    links,
    weights: [],
    pctm: { profile: 'ml1m', catalog: [...catalog.keys()].map((id) => [id, count(id)]) },
    starters: ['1', '2', '3', '4', '5', '6', '7', '8'],
  }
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
  if (!candidates.length) return { items: [], more: false }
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
  return { items: options, more: candidates.length > options.length }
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
  const pctm = watched.length ? data.pctm : undefined
  const history = pctm ? watched : watched.slice(-20)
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
    ...(pctm ? { pctm } : {}),
    popular: pctm ? [] : popular.slice(0, 10),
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
