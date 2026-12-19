import { useMemo, useState } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { Button } from '../../../components/ui/button.tsx'
import { trainLesson } from '../../../lib/lesson.ts'
import { useDemo } from '../../../lib/useDemo.ts'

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

function Sequence({ ko, films, swap }: { ko: boolean; films: string[]; swap: () => void }) {
  const swapLater = ko ? '두 번째와 세 번째 바꾸기' : 'Swap second and third'
  const swapMine = ko ? '내 시청 순서 바꾸기' : 'Reverse my history'
  return (
    <>
      <div className="film-strip">
        {films.map((id, i) => (
          <div key={id} data-film={id}>
            <span>{i + 1}</span>
            <strong>{film(id, ko)}</strong>
          </div>
        ))}
      </div>
      <Button variant="outline" onClick={swap}>
        <ArrowLeftRight aria-hidden="true" size={16} />
        {films.length === 3 ? swapLater : swapMine}
      </Button>
    </>
  )
}

function Distance({ ko }: { ko: boolean }) {
  const [reverse, setReverse] = useState(false)
  const [people, setPeople] = useState(1)
  const pair = ['The Martian', 'Gravity']
  const order = reverse ? pair.toReversed() : pair
  return (
    <figure className="guide-figure not-content lesson">
      <Sequence
        ko={ko}
        films={['Interstellar', ...order]}
        swap={() => {
          setReverse(!reverse)
        }}
      />
      <label>
        {ko ? '같은 순서로 본 사람' : 'Viewers in this order'} · {people}
        {ko ? '명' : ''}
        <input
          type="range"
          min="1"
          max="4"
          value={people}
          onChange={(e) => {
            setPeople(e.target.valueAsNumber)
          }}
        />
      </label>
      <output>
        {pair.map((id) => {
          const distance = order.indexOf(id) + 1
          const points = people / distance
          return (
            <div key={id} className="points">
              <strong>{film(id, ko)}</strong>
              <span>
                {people} × {1 / distance} = <b>{points}</b>
              </span>
              <div>
                <div style={{ width: points * 25 + '%' }} />
              </div>
            </div>
          )
        })}
      </output>
      <figcaption>
        {ko
          ? '인터스텔라 다음에 본 두 영화의 전이 점수'
          : 'Transition points from Interstellar to each film'}
      </figcaption>
    </figure>
  )
}

function Personal({ ko }: { ko: boolean }) {
  const { session, failed } = useDemo(false, ko)
  const [reverse, setReverse] = useState(false)
  const [extra, setExtra] = useState(0)
  const rank = useMemo(() => session && trainLesson(session.engine, extra), [session, extra])
  const history = reverse ? ['John Wick', 'Interstellar'] : ['Interstellar', 'John Wick']
  if (failed) return <p>{ko ? '실험을 불러오지 못했습니다.' : 'Experiment unavailable.'}</p>
  if (!rank)
    return (
      <p>
        {ko
          ? '직접 실험하려면 JavaScript와 WebAssembly가 필요합니다.'
          : 'The experiment requires JavaScript and WebAssembly.'}
      </p>
    )
  const changed = ko
    ? '존 윅 → 매드 맥스는 그대로 4회입니다. 매드 맥스의 전체 시청 횟수만 ' +
      (4 + extra) +
      '회가 됐습니다.'
    : 'John Wick → Mad Max still occurs four times. Total Mad Max views rose to ' +
      (4 + extra) +
      '.'
  const equal = ko
    ? '두 후보 모두 4회씩 봤습니다. 마지막에 본 영화와 이어지는 후보가 앞섭니다.'
    : 'Both candidates have four views. The follow-up to your latest film leads.'
  const items = rank(history)
  return (
    <figure className="guide-figure not-content lesson">
      <Sequence
        ko={ko}
        films={history}
        swap={() => {
          setReverse(!reverse)
        }}
      />
      <label>
        {ko ? '매드 맥스만 본 추가 인원' : 'Extra viewers of Mad Max alone'} · {extra}
        {ko ? '명' : ''}
        <input
          type="range"
          min="0"
          max="4"
          value={extra}
          onChange={(e) => {
            setExtra(e.target.valueAsNumber)
          }}
        />
      </label>
      <output>
        <div className="ranking">
          {items.map((id, i) => (
            <strong key={id} data-film={id}>
              {i + 1}. {film(id, ko)}
            </strong>
          ))}
        </div>
        {extra > 0 ? changed : equal}
      </output>
      <figcaption>
        {ko
          ? '브라우저에서 계산한 PCTM 추천 순위 · 가상 기록'
          : 'PCTM ranking computed in your browser · fictional histories'}
      </figcaption>
    </figure>
  )
}

export default function Lesson({ ko, distance = false }: { ko: boolean; distance?: boolean }) {
  return distance ? <Distance ko={ko} /> : <Personal ko={ko} />
}
