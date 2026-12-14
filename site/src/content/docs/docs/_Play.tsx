import { useEffect, useState } from 'react'
import { ArrowUpRight, RotateCcw, Play } from 'lucide-react'
import engineUrl from '../../../../../engine/dist/engine_bg.wasm?url'
import { Button } from '../../../components/ui/button.tsx'
import { exampleCatalog, loadDemo, recommend, video } from '../../../lib/demo.ts'

type Session = Awaited<ReturnType<typeof loadDemo>>

export default function PlayDemo({ ko }: { ko: boolean }) {
  const [session, setSession] = useState<Session>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    async function start() {
      try {
        const loaded = await loadDemo(false, engineUrl, ko)
        if (active) setSession(loaded)
      } catch {
        if (active) setFailed(true)
      }
    }
    void start()
    return () => {
      active = false
    }
  }, [ko])

  if (failed)
    return (
      <p role="alert">
        {ko
          ? '데모를 불러오지 못했습니다. ‘첫 모델 학습하기’에서 Docker 실습을 진행하세요.'
          : 'The demo could not load. Open “Train your first model” for the Docker walkthrough.'}
      </p>
    )
  return <Playground ko={ko} session={session} />
}

function Playground({ ko, session }: { ko: boolean; session: Session | undefined }) {
  const [history, setHistory] = useState<string[]>([])
  const results = session
    ? recommend(session.engine, session.data, history).results
    : [...exampleCatalog(ko).catalog.values()].map((item, i) => ({ item, popularRank: i + 1 }))
  const last = history.at(-1)
  const title = session && last && video(session.data, last).title
  const initial = ko ? '시청 전 · 인기순' : 'Before your first watch · Popular'
  const complete = ko ? '16편을 모두 봤습니다.' : 'You’ve watched all 16 videos.'
  const label = title ? after(title, ko) : initial
  return (
    <div className="watch-demo not-content" aria-busy={!session} data-pagefind-ignore="">
      <div className="watch-heading">
        <output>
          <strong>{results.length ? label : complete}</strong>
        </output>
        <Button
          id="watch-reset"
          variant="ghost"
          disabled={!last}
          onClick={(event) => {
            setHistory([])
            if (!event.detail)
              requestAnimationFrame(() =>
                document.querySelector<HTMLButtonElement>('.watch-demo [data-pick]')?.focus(),
              )
          }}
        >
          <RotateCcw size={15} aria-hidden="true" />
          {ko ? '초기화' : 'Reset'}
        </Button>
      </div>
      <ol>
        {results.slice(0, 3).map(({ item, popularRank }, index) => (
          <li key={item.id}>
            <Button
              variant="outline"
              disabled={!session}
              data-pick={session && item.id}
              onClick={(event) => {
                setHistory([...history, item.id])
                if (!event.detail)
                  requestAnimationFrame(() => {
                    const options =
                      document.querySelectorAll<HTMLButtonElement>('.watch-demo [data-pick]')
                    const target =
                      options[Math.min(index, options.length - 1)] ??
                      document.getElementById('watch-reset')
                    target?.focus()
                  })
              }}
            >
              <span
                aria-hidden="true"
                className="poster"
                style={{ backgroundPosition: posterPosition(item.id) }}
              />
              <span className="place">{index + 1}</span>
              <strong>{item.title}</strong>
              <span className="change">
                {last && popularRank > index + 1 && <ArrowUpRight size={16} aria-hidden="true" />}
                {last ? popularity(popularRank, ko) : String(item.seconds) + (ko ? '초' : 's')}
              </span>
              <Play size={14} aria-hidden="true" fill="currentColor" />
            </Button>
          </li>
        ))}
      </ol>
      <small>
        {ko
          ? `가상 영상 16편 중 ${history.length}편 시청 · 이 탭에서만 계산합니다.`
          : `${history.length} of 16 fictional videos watched · Runs in this tab only.`}
      </small>
    </div>
  )
}

function after(title: string, ko: boolean) {
  return ko ? `‘${title}’ 다음 추천` : `After “${title}”`
}

function popularity(rank: number, ko: boolean) {
  return ko ? `인기 ${rank}위` : `Popular #${rank}`
}

// The 4 × 4 sheet follows the example catalog IDs, independent of rank and locale.
function posterPosition(id: string) {
  const cell = Number(id) - 1
  return `${((cell % 4) * 100) / 3}% ${(Math.floor(cell / 4) * 100) / 3}%`
}
