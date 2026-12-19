import type { Engine } from '../../../runtime/engine.ts'

export function trainLesson(engine: Engine, extra: number) {
  const histories = [
    ...Array.from({ length: 4 }, () => ['Interstellar', 'The Martian']),
    ...Array.from({ length: 4 }, () => ['John Wick', 'Mad Max']),
    ...Array.from({ length: extra }, () => ['Mad Max']),
  ]
  const { rows, frequencies } = engine.train({
    histories,
    minSupport: 1,
    width: 0,
    profile: 'ml1m',
  })
  const catalog = rows.map<[string, number]>(([id], i) => {
    const count = frequencies[i]
    if (count === undefined) throw new Error('Missing view count')
    return [id, count]
  })
  return (history: string[]) =>
    engine.rank({
      history,
      excluded: history,
      rows: rows.filter(([id]) => history.includes(id)),
      pctm: { profile: 'ml1m', catalog },
      popular: [],
      seed: [],
      limit: 2,
    }).items
}
