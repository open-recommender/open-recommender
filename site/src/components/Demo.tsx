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

function Label({ item }: { item: Video }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <strong className="truncate font-semibold">{item.title}</strong>
      <span className="text-xs text-muted-foreground">
        #{item.id} · {item.seconds}s
      </span>
    </span>
  )
}

function why(reason: Ranking['results'][number]['reason'], snapshot: boolean) {
  if (!reason) return snapshot ? '7-day popularity' : 'Sample popularity'
  if (!reason.viewers) return `After ${title(reason.from)}`
  return `${reason.viewers} viewers after ${title(reason.from)}`
}

function Rankings({
  ranking,
  watch,
  snapshot,
}: {
  ranking: Ranking
  watch: Watch
  snapshot: boolean
}) {
  if (!ranking.results.length) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>You’ve seen the entire sample.</EmptyTitle>
          <EmptyDescription>Reset your history to try another sequence.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }
  return (
    <Table aria-label="Ranked videos and their positions by popularity">
      <TableHeader>
        <TableRow>
          <TableHead className="w-12 text-right" scope="col">
            Rank
          </TableHead>
          <TableHead scope="col">Video</TableHead>
          <TableHead className="hidden sm:table-cell" scope="col">
            Why this video?
          </TableHead>
          <TableHead scope="col" className="text-right">
            <span className="hidden sm:inline">Popularity rank</span>
            <span className="sm:hidden">Popular</span>
          </TableHead>
          <TableHead scope="col" className="text-right">
            <span className="sr-only">Mark watched</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {ranking.results.map(({ item, reason, popularRank }, i) => (
          <TableRow key={item.id}>
            <TableCell className="text-right">{i + 1}</TableCell>
            <TableCell>
              <Label item={item} />
              <span className="mt-1 block text-xs whitespace-normal text-muted-foreground sm:hidden">
                {why(reason, snapshot)}
              </span>
            </TableCell>
            <TableCell className="hidden sm:table-cell">{why(reason, snapshot)}</TableCell>
            <TableCell className="text-right">{popularRank.toLocaleString('en-US')}</TableCell>
            <TableCell className="text-right">
              <Button
                variant="outline"
                aria-label={`Mark ${title(item)} as watched`}
                id={'result-' + String(i)}
                onClick={(event) => {
                  watch(item.id)
                  restoreFocus(event.currentTarget.id, event.detail)
                }}
              >
                <Plus data-icon="inline-start" aria-hidden="true" />
                <span className="hidden sm:inline">Watched</span>
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function summary(ranking: Ranking, count: number) {
  if (!count) return 'With no history, your list starts in popularity order.'
  if (ranking.strategy === 'empty') return 'No unseen videos remain.'
  if (ranking.strategy === 'popular')
    return 'No related videos remain. Showing unseen videos by popularity.'
  const personal = ranking.results.filter((row) => row.reason).length
  return `${personal} personalized · ${ranking.different} outside the popular top 10. Watched videos are excluded.`
}

function Playground({ session, snapshot }: { session: Session; snapshot: boolean }) {
  const { data, engine } = session
  const [history, setHistory] = useState<string[]>([])
  const [page, setPage] = useState(0)
  const options = picks(data, history, page)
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
      <div className="flex items-center justify-between gap-2">
        <Badge variant="secondary">
          {snapshot ? 'KuaiRand-Pure · demo filter' : 'Fictional sample'}
        </Badge>
        <Button
          variant="ghost"
          disabled={options.length < 4}
          onClick={() => {
            setPage(page + 1)
          }}
        >
          <Shuffle data-icon="inline-start" aria-hidden="true" />
          More picks
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
        {options.map((item, i) => (
          <Button
            key={item.id}
            size="video"
            variant="outline"
            aria-label={`Add ${title(item)} to your watch history`}
            id={'pick-' + String(i)}
            onClick={(event) => {
              watch(item.id)
              restoreFocus(event.currentTarget.id, event.detail)
            }}
          >
            <Label item={item} />
            <Plus data-icon="inline-end" aria-hidden="true" className="ml-auto" />
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <strong className="mr-auto text-sm">History ({history.length})</strong>
        <Button
          variant="ghost"
          disabled={!history.length}
          onClick={() => {
            setHistory(history.slice(0, -1))
          }}
        >
          <Undo2 data-icon="inline-start" aria-hidden="true" />
          Undo
        </Button>
        <Button variant="ghost" disabled={!history.length && !page} id="reset" onClick={reset}>
          <RotateCcw data-icon="inline-start" aria-hidden="true" />
          Reset
        </Button>
      </div>
      {history.length > 0 && (
        <ol className="flex flex-wrap gap-2">
          {history.map((id) => (
            <li key={id}>
              <Button
                variant="secondary"
                size="sm"
                aria-label={`Remove ${title(video(data, id))}`}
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
        <h2>{ranking.strategy === 'personalized' ? 'Up next for you' : 'Popular videos'}</h2>
        <p className="text-muted-foreground">{summary(ranking, history.length)}</p>
      </div>
      <Rankings ranking={ranking} snapshot={snapshot} watch={watch} />
    </div>
  )
}

export default function Demo({ snapshot }: { snapshot: boolean }) {
  const [session, setSession] = useState<Session>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    async function start() {
      try {
        const data = await loadDemo(snapshot, engineUrl)
        if (active) setSession(data)
      } catch {
        if (active) setFailed(true)
      }
    }
    void start()
    return () => {
      active = false
    }
  }, [snapshot])
  if (failed)
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn’t load the demo.</AlertTitle>
        <AlertDescription>
          Refresh this page or <a href="/benchmarks/">open the offline results</a>.
        </AlertDescription>
      </Alert>
    )
  if (!session)
    return (
      <div aria-live="polite">
        <span className="sr-only">Loading the recommendation engine…</span>
        <Skeleton className="h-20 w-full" />
      </div>
    )
  return <Playground session={session} snapshot={snapshot} />
}
