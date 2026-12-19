import { useMemo, useState, useEffect } from 'react'
import { ArrowLeftRight, RotateCcw, Play } from 'lucide-react'
import { Button } from '../../../components/ui/button.tsx'
import { trainLesson } from '../../../lib/lesson.ts'
import { loadBrowserEngine } from '../../../lib/useDemo.ts'

const korean = new Map([
  ['Interstellar', '인터스텔라'],
  ['Gravity', '그래비티'],
  ['The Martian', '마션'],
  ['John Wick', '존 윅'],
  ['Mad Max', '매드 맥스'],
])

function film(id: string, ko: boolean) {
  return ko ? korean.get(id) : id
}

type Mode = 'distance' | 'recent' | 'popular'
type Props = { ko: boolean; mode: Mode }

function Cards({ ko, films }: { ko: boolean; films: string[] }) {
  return (
    <span className="film-strip">
      {films.map((id, i) => (
        <span key={id} data-film={id} data-target={id}>
          <small>{i + 1}</small>
          <strong>{film(id, ko)}</strong>
        </span>
      ))}
    </span>
  )
}

function Distance({ ko, reverse, people }: { ko: boolean; reverse: boolean; people: number }) {
  const pair = ['The Martian', 'Gravity']
  const order = reverse ? pair.toReversed() : pair
  return (
    <>
      <svg viewBox="0 0 300 46" aria-hidden="true" className="routes">
        <g data-target={order[0]}>
          <path d="M46 1 Q100 43 146 5" />
          <polygon points="151,1 141,4 147,10" />
          <text x="100" y="26">
            +1
          </text>
        </g>
        <g data-target={order[1]}>
          <path d="M46 1 Q150 86 249 5" />
          <polygon points="255,1 245,4 251,10" />
          <text x="191" y="40">
            +0.5
          </text>
        </g>
      </svg>
      <div aria-live="polite">
        {pair.map((id) => {
          const distance = order.indexOf(id) + 1
          const points = people / distance
          return (
            <div key={id} className="points" data-target={id}>
              <strong>{film(id, ko)}</strong>
              <span>
                {people} × {1 / distance} = <b>{points}</b>
              </span>
              <div>
                <div style={{ width: points * 25 + '%', animationDelay: distance * 180 + 'ms' }} />
              </div>
            </div>
          )
        })}
        <p>
          {film(order[0] ?? '', ko)}
          {ko ? '까지 한 칸이라 한 명당 1점, ' : ' is one step away (+1 per viewer). '}
          {film(order[1] ?? '', ko)}
          {ko ? '까지 두 칸이라 0.5점입니다.' : ' is two steps away (+0.5).'}
        </p>
      </div>
    </>
  )
}

function Ranking({ ko, history, extra, mode }: { history: string[]; extra: number } & Props) {
  const [engine, setEngine] = useState<Awaited<ReturnType<typeof loadBrowserEngine>>>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    void loadBrowserEngine()
      .then(setEngine)
      .catch(() => {
        setFailed(true)
      })
  }, [])
  const rank = useMemo(() => engine && trainLesson(engine, extra), [engine, extra])
  if (failed)
    return (
      <p role="alert">
        {ko
          ? '순위를 불러오지 못했습니다. 페이지를 새로 열어 주세요.'
          : 'Reload the page to retry the ranking.'}
      </p>
    )
  if (!rank) return <p aria-live="polite">{ko ? '추천 계산 중…' : 'Calculating…'}</p>
  const items = rank(history)
  const winner = film(items[0] ?? '', ko)
  const last = film(history.at(-1) ?? '', ko)
  let reason = ko
    ? `최근에 본 영화는 ${last}입니다. 네 명의 기록에서 ${last} → ${winner} 순서로 이어졌습니다.`
    : `Four people watched ${winner} right after your latest film, ${last}.`
  if (mode === 'popular') {
    reason = ko
      ? `매드 맥스 시청 ${4 + extra}회 중 존 윅 바로 다음에 본 횟수는 4회입니다.`
      : `Of ${4 + extra} Mad Max views, four came right after John Wick.`
    if (extra)
      reason += ko
        ? ' 인기도 보정으로 마션이 2위에서 1위로 올라갑니다.'
        : 'After adjusting for popularity, The Martian moves from second to first.'
  }
  return (
    <div aria-live="polite" aria-atomic="true">
      <div className="ranking">
        {items.map((id, i) => (
          <strong key={id} data-film={id}>
            {i + 1}. {film(id, ko)}
          </strong>
        ))}
      </div>
      <p>{reason}</p>
    </div>
  )
}

function Counter({
  ko,
  distance,
  count,
  setCount,
  replay,
}: {
  ko: boolean
  distance: boolean
  count: number
  setCount: (value: number) => void
  replay: () => void
}) {
  const label = ko ? '같은 순서로 본 사람' : 'Viewers in this order'
  const extra = ko ? '매드 맥스만 본 추가 인원' : 'Extra Mad Max viewers'
  const offset = distance ? 1 : 0
  return (
    <div className="counter">
      <label>
        {distance ? label : extra} · {count + offset}
        {ko ? '명' : ''}
        <input
          type="range"
          min={offset}
          max={4}
          value={count + offset}
          onChange={(e) => {
            setCount(e.target.valueAsNumber - offset)
          }}
        />
      </label>
      {distance && (
        <Button variant="outline" onClick={replay}>
          <Play size={14} aria-hidden="true" />
          {ko ? '다시 보기' : 'Replay'}
        </Button>
      )}
    </div>
  )
}

function lessonText(ko: boolean, distance: boolean) {
  const title = {
    distance: ko ? '인터스텔라 다음 순서' : 'After Interstellar',
    recent: ko ? '내가 본 순서' : 'My viewing order',
    popular: ko ? '전체 인기의 영향' : 'Popularity effect',
  }
  const reset = ko ? '초기화' : 'Reset'
  const swap = ko ? '두 영화 순서 바꾸기' : 'Swap films'
  const later = ko ? '두 번째와 세 번째 바꾸기' : 'Swap second and third'
  return { title, reset, swap: distance ? later : swap }
}

export default function Lesson({ ko, mode }: Props) {
  const [reverse, setReverse] = useState(false)
  const [count, setCount] = useState(0)
  const [replay, setReplay] = useState(0)
  const distance = mode === 'distance'
  const popular = mode === 'popular'
  const pair = distance ? ['The Martian', 'Gravity'] : ['Interstellar', 'John Wick']
  const history = reverse ? pair.toReversed() : pair
  const { title, reset, swap } = lessonText(ko, distance)
  return (
    <figure className="guide-figure not-content lesson" data-pagefind-ignore="">
      <div className="lesson-head">
        <strong>{title[mode]}</strong>
        <Button
          variant="ghost"
          onClick={() => {
            setReverse(false)
            setCount(0)
            setReplay(0)
          }}
        >
          <RotateCcw size={15} aria-hidden="true" />
          {reset}
        </Button>
      </div>
      {popular ? (
        <p>{ko ? '내 기록 · 인터스텔라 → 존 윅' : 'My history · Interstellar → John Wick'}</p>
      ) : (
        <Button
          className="swap"
          variant="outline"
          onClick={() => {
            setReverse(!reverse)
          }}
        >
          <Cards ko={ko} films={distance ? ['Interstellar', ...history] : history} />
          <span>
            <ArrowLeftRight size={16} aria-hidden="true" />
            {swap}
          </span>
        </Button>
      )}
      {distance && (
        <Distance
          key={[count, reverse, replay].join()}
          ko={ko}
          reverse={reverse}
          people={count + 1}
        />
      )}
      {mode !== 'recent' && (
        <Counter
          ko={ko}
          distance={distance}
          count={count}
          setCount={setCount}
          replay={() => {
            setReplay(replay + 1)
          }}
        />
      )}
      {!distance && <Ranking ko={ko} mode={mode} history={history} extra={count} />}
    </figure>
  )
}
