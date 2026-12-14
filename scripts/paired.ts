// One observation per eligible user. Keep the two predictions paired.
interface Pair {
  eventCount: number
  popular: number
  pctm: number
}

function percentile(ordered: number[], fraction: number) {
  const offset = (ordered.length - 1) * fraction
  const lower = ordered.at(Math.floor(offset))
  const upper = ordered.at(Math.ceil(offset))
  if (lower === undefined || upper === undefined) throw new Error('Missing quantile')
  return lower + (upper - lower) * (offset - Math.floor(offset))
}

function interval(deltas: number[]) {
  if (deltas.every((value) => value === deltas[0])) return null
  // Seeded xorshift32 for reproducible offline sampling. Its nonzero cycle
  // has 2^32 - 1 values. Drop the incomplete block before taking a remainder.
  let state = 422
  const size = deltas.length
  const ceiling = 0xffff_ffff - (0xffff_ffff % size)
  const draws = []
  for (let draw = 0; draw < 2000; draw++) {
    let sum = 0
    for (let i = 0; i < size; i++) {
      do {
        state ^= state << 13
        state ^= state >>> 17
        state ^= state << 5
      } while (state >>> 0 > ceiling)
      const delta = deltas[((state >>> 0) - 1) % size]
      if (delta === undefined) throw new Error('Missing user pair')
      sum += delta
    }
    draws.push(sum / size)
  }
  const ordered = draws.toSorted((a, b) => a - b)
  return [percentile(ordered, 0.025), percentile(ordered, 0.975)]
}

export function paired(pairs: Pair[]) {
  const deltas = pairs.map(({ pctm, popular }) => pctm - popular)
  const better = deltas.filter((score) => score > 0).length
  const worse = deltas.filter((score) => score < 0).length
  const reference = pairs.reduce((sum, pair) => sum + pair.popular, 0)
  const difference = deltas.reduce((sum, delta) => sum + delta, 0)
  return {
    better,
    same: pairs.length - better - worse,
    worse,
    ndcgDelta: pairs.length ? difference / pairs.length : null,
    relativeGain: reference ? difference / reference : null,
    difference95: interval(deltas),
  }
}

export function byHistory(pairs: Pair[]) {
  const groups = Object.groupBy(pairs, ({ eventCount }) => {
    if (eventCount <= 5) return '1-5'
    return eventCount <= 20 ? '6-20' : '21+'
  })
  return Object.fromEntries(
    Object.entries(groups).map(([key, group]) => [
      key,
      {
        eligible: group.length,
        popularNdcgAt10: group.reduce((sum, pair) => sum + pair.popular, 0) / group.length,
        pctmNdcgAt10: group.reduce((sum, pair) => sum + pair.pctm, 0) / group.length,
      },
    ]),
  )
}
