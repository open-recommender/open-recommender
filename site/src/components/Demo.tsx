import engineUrl from '../../../engine/dist/engine_bg.wasm?url'
import { useEffect, useState } from 'react'
import { Plus, RotateCcw, Shuffle, Undo2, X } from 'lucide-react'
import { loadDemo, picks, recommend, video, type Video } from '../lib/demo.ts'
import { Alert, AlertDescription, AlertTitle } from './ui/alert.tsx'
import { Button } from './ui/button.tsx'
import { Badge } from './ui/badge.tsx'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from './ui/empty.tsx'
import { Separator } from './ui/separator.tsx'
import { Skeleton } from './ui/skeleton.tsx'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.tsx'

type Session = Awaited<ReturnType<typeof loadDemo>>
type Ranking = ReturnType<typeof recommend>
interface Options {
  ko: boolean
  snapshot: boolean
}
type Watch = (id: string) => void

function restoreFocus(slot: string, detail: number) {
  if (detail !== 0) return
  requestAnimationFrame(() => {
    const target = document.getElementById(slot) ?? document.getElementById('reset')
    target?.focus()
  })
}

function title(item: Video) {
  return `${item.title} #${item.id}`
}

function Label({ item, ko }: { item: Video; ko: boolean }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <strong className="truncate font-semibold">{item.title}</strong>
      <span className="text-xs text-muted-foreground">
        #{item.id} · {item.seconds}
        {ko ? '초' : 's'}
      </span>
    </span>
  )
}

function why(
  reason: Ranking['results'][number]['reason'],
  snapshot: boolean,
  ko: boolean,
  personalized: boolean,
) {
  if (!snapshot && personalized && !reason)
    return ko ? '시청 횟수가 적어 가산점' : 'Boost for fewer views'
  if (ko) {
    if (!reason) return snapshot ? '7일 인기순' : '예시 인기순'
    return reason.viewers
      ? `${title(reason.from)} 다음에 ${reason.viewers}명이 시청`
      : `${title(reason.from)} 시청 기록`
  }
  if (!reason) return snapshot ? '7-day popularity' : 'Sample popularity'
  if (!reason.viewers) return `After ${title(reason.from)}`
  return `${reason.viewers} viewers after ${title(reason.from)}`
}

function Rankings({
  ranking,
  watch,
  snapshot,
  ko,
}: Options & {
  ranking: Ranking
  watch: Watch
}) {
  if (!ranking.results.length) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>
            {ko ? '준비된 영상을 모두 봤습니다.' : 'You’ve seen the entire sample.'}
          </EmptyTitle>
          <EmptyDescription>
            {ko
              ? '초기화한 뒤 다른 순서로 선택해 보세요.'
              : 'Reset your history to try another sequence.'}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }
  return (
    <Table
      aria-label={
        ko ? '추천 순위와 인기 순위 비교' : 'Ranked videos and their positions by popularity'
      }
    >
      <TableHeader>
        <TableRow>
          <TableHead className="w-12 text-right" scope="col">
            {ko ? '순위' : 'Rank'}
          </TableHead>
          <TableHead scope="col">{ko ? '영상' : 'Video'}</TableHead>
          <TableHead className="hidden sm:table-cell" scope="col">
            {ko ? '추천 이유' : 'Why this video?'}
          </TableHead>
          <TableHead scope="col" className="text-right">
            <span className="hidden sm:inline">{ko ? '인기 순위' : 'Popularity rank'}</span>
            <span className="sm:hidden">{ko ? '인기' : 'Popular'}</span>
          </TableHead>
          <TableHead scope="col" className="text-right">
            <span className="sr-only">{ko ? '시청 기록에 추가' : 'Mark watched'}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {ranking.results.map(({ item, reason, popularRank }, i) => (
          <TableRow key={item.id}>
            <TableCell className="text-right">{i + 1}</TableCell>
            <TableCell>
              <Label item={item} ko={ko} />
              <span className="mt-1 block text-xs whitespace-normal text-muted-foreground sm:hidden">
                {why(reason, snapshot, ko, ranking.strategy === 'personalized')}
              </span>
            </TableCell>
            <TableCell className="hidden whitespace-normal sm:table-cell">
              {why(reason, snapshot, ko, ranking.strategy === 'personalized')}
            </TableCell>
            <TableCell className="text-right">
              {popularRank.toLocaleString(ko ? 'ko-KR' : 'en-US')}
            </TableCell>
            <TableCell className="text-right">
              <Button
                variant="outline"
                aria-label={ko ? `${title(item)} 시청으로 표시` : `Mark ${title(item)} as watched`}
                id={'result-' + String(i)}
                onClick={(event) => {
                  watch(item.id)
                  restoreFocus(event.currentTarget.id, event.detail)
                }}
              >
                <Plus data-icon="inline-start" aria-hidden="true" />
                <span className="hidden sm:inline">{ko ? '시청함' : 'Watched'}</span>
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function summary(ranking: Ranking, count: number, ko: boolean) {
  const total = ranking.results.length
  if (ko) {
    if (!count) return '아직 본 영상이 없어 인기순으로 보여 드립니다.'
    if (ranking.strategy === 'empty') return '남은 영상이 없습니다.'
    if (ranking.strategy === 'popular')
      return '관련 영상이 남아 있지 않아 안 본 영상을 인기순으로 보여 드립니다.'
    return `추천 ${total}편 중 ${ranking.different}편은 인기순 상위 10편에 없던 영상입니다.`
  }
  if (!count) return 'With no history, your list starts in popularity order.'
  if (ranking.strategy === 'empty') return 'No unseen videos remain.'
  if (ranking.strategy === 'popular')
    return 'No related videos remain. Showing unseen videos by popularity.'
  return `${total} suggestions · ${ranking.different} outside the popular top 10. Watched videos are excluded.`
}

function Playground({ session, snapshot, ko }: Options & { session: Session }) {
  const { data, engine } = session
  const [history, setHistory] = useState<string[]>([])
  const [page, setPage] = useState(0)
  const { items: options, more } = picks(data, history, page)
  const text = ko
    ? {
        real: 'KuaiRand-Pure · 데모 필터',
        sample: '가상 시청 기록 · PCTM',
        personal: '다음 추천 영상',
        popular: '인기 영상',
        next: '다른 영상',
        history: '시청 기록',
        undo: '실행 취소',
        reset: '초기화',
      }
    : {
        real: 'KuaiRand-Pure · demo filter',
        sample: 'Fictional sample · PCTM',
        personal: 'Up next for you',
        popular: 'Popular videos',
        next: 'More picks',
        history: 'History',
        undo: 'Undo',
        reset: 'Reset',
      }
  const watch = (id: string) => {
    setHistory((previous) => (previous.includes(id) ? previous : [...previous, id]))
  }
  const reset = () => {
    setHistory([])
    setPage(0)
  }
  const ranking = recommend(engine, data, history)
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Badge variant="secondary">{snapshot ? text.real : text.sample}</Badge>
        <Button
          variant="ghost"
          disabled={!more}
          onClick={() => {
            setPage(page + 1)
          }}
        >
          <Shuffle data-icon="inline-start" aria-hidden="true" />
          {text.next}
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
        {options.map((item, i) => (
          <Button
            key={item.id}
            size="video"
            variant="outline"
            aria-label={
              ko ? `${title(item)} 시청 기록에 추가` : `Add ${title(item)} to your watch history`
            }
            id={'pick-' + String(i)}
            onClick={(event) => {
              watch(item.id)
              restoreFocus(event.currentTarget.id, event.detail)
            }}
          >
            <Label item={item} ko={ko} />
            <Plus data-icon="inline-end" aria-hidden="true" className="ml-auto" />
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <strong className="mr-auto text-sm">
          {text.history} ({history.length})
        </strong>
        <Button
          variant="ghost"
          disabled={!history.length}
          onClick={() => {
            setHistory(history.slice(0, -1))
          }}
        >
          <Undo2 data-icon="inline-start" aria-hidden="true" />
          {text.undo}
        </Button>
        <Button variant="ghost" disabled={!history.length && !page} id="reset" onClick={reset}>
          <RotateCcw data-icon="inline-start" aria-hidden="true" />
          {text.reset}
        </Button>
      </div>
      {history.length > 0 && (
        <ol className="flex flex-wrap gap-2">
          {history.map((id) => (
            <li key={id}>
              <Button
                variant="secondary"
                size="sm"
                aria-label={
                  ko ? `${title(video(data, id))} 기록 삭제` : `Remove ${title(video(data, id))}`
                }
                onClick={(event) => {
                  setHistory(history.filter((value) => id !== value))
                  restoreFocus('pick-0', event.detail)
                }}
              >
                {title(video(data, id))}
                <X data-icon="inline-end" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ol>
      )}
      <Separator />
      <div className="flex flex-col gap-2" aria-live="polite" aria-atomic="true">
        <h2>{ranking.strategy === 'personalized' ? text.personal : text.popular}</h2>
        <p className="text-muted-foreground">{summary(ranking, history.length, ko)}</p>
      </div>
      <Rankings ko={ko} ranking={ranking} snapshot={snapshot} watch={watch} />
    </div>
  )
}

export default function Demo({ snapshot, ko }: Options) {
  const [session, setSession] = useState<Session>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    async function start() {
      try {
        const data = await loadDemo(snapshot, engineUrl, ko)
        if (active) setSession(data)
      } catch {
        if (active) setFailed(true)
      }
    }
    void start()
    return () => {
      active = false
    }
  }, [snapshot, ko])
  if (failed)
    return (
      <Alert variant="destructive">
        <AlertTitle>{ko ? '데모를 불러올 수 없습니다.' : 'Couldn’t load the demo.'}</AlertTitle>
        <AlertDescription>
          {ko ? (
            <>
              새로고침하거나 <a href="/ko/benchmarks/">실험 결과를 확인하세요</a>.
            </>
          ) : (
            <>
              Refresh this page or <a href="/benchmarks/">open the offline results</a>.
            </>
          )}
        </AlertDescription>
      </Alert>
    )
  if (!session)
    return (
      <div aria-live="polite">
        <span className="sr-only">
          {ko ? '추천 엔진을 불러오는 중입니다.' : 'Loading the recommendation engine…'}
        </span>
        <Skeleton className="h-20 w-full" />
      </div>
    )
  return <Playground ko={ko} session={session} snapshot={snapshot} />
}
