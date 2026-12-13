import benchmark from '../../../benchmarks/expected.json'
import holdout from '../../../benchmarks/holdout.json'
import reference from '../../../benchmarks/pctm.json'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.tsx'

const models = { ...benchmark.models, ml1m: reference.models.ml1m }
const methods = [
  ['pop', '7-day popularity', '7일 인기순'],
  ['daily', '24-hour popularity', '24시간 인기순'],
  ['last', 'Last video only', '마지막 영상 기준'],
  ['ml1m', 'Server PCTM (ml1m)', '서버 PCTM (ml1m)'],
  ['pctm', 'Earlier approximation', '이전 근사 방식'],
  ['demo', 'Approximation · research filter', '근사 방식 · 연구용 필터'],
] as const

const rates = Object.values(models).map(({ hit }) => hit)
const scale = Math.ceil(Math.max(...rates) * 10) / 10

export default function Results({ ko }: { ko: boolean }) {
  const count = new Intl.NumberFormat(ko ? 'ko-KR' : 'en-US')
  const viewers = count.format(benchmark.evaluated)
  const hitsLabel = ko ? '적중 수' : 'Hits'
  const videosLabel = ko ? '고유 영상 수' : 'Unique videos'
  return (
    <Table
      className="max-md:block"
      aria-label={
        ko
          ? `재방문 시청자 ${viewers}명의 다음 영상 예측 결과`
          : `Next-video predictions for ${viewers} returning viewers`
      }
    >
      <TableHeader className="max-md:block">
        <TableRow className="max-md:grid max-md:grid-cols-2 max-md:items-center">
          <TableHead scope="col" className="max-md:h-auto max-md:py-2">
            {ko ? '추천 방식' : 'Method'}
          </TableHead>
          <TableHead scope="col" className="text-right max-md:h-auto">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xs">0–{scale * 100}%</span>
              {ko ? '적중률' : 'Hit@10'}
            </div>
          </TableHead>
          <TableHead scope="col" className="text-right max-md:sr-only">
            {hitsLabel}
          </TableHead>
          <TableHead scope="col" className="text-right max-md:sr-only">
            NDCG@10
          </TableHead>
          <TableHead scope="col" className="text-right max-md:sr-only">
            {videosLabel}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody className="max-md:block">
        {methods.map(([key, english, korean]) => {
          const { hit, hits, ndcg, unique } = models[key]
          return (
            <TableRow
              key={key}
              className="max-md:grid max-md:grid-cols-6 max-md:items-center max-md:py-3"
            >
              <TableHead scope="row" className="max-md:col-span-3 max-md:h-auto">
                <span className="block whitespace-normal">{ko ? korean : english}</span>
              </TableHead>
              <TableCell className="text-right max-md:col-span-3 max-md:py-0">
                <div className="grid items-center gap-1 md:min-w-52 md:grid-cols-[1fr_7ch] md:gap-3">
                  <span aria-hidden="true" className="h-2 rounded-sm bg-muted">
                    <span
                      className="block h-full rounded-sm bg-foreground"
                      style={{ width: `${(hit / scale) * 100}%` }}
                    />
                  </span>
                  <strong>{(hit * 100).toFixed(2)}%</strong>
                </div>
              </TableCell>
              {[
                [hitsLabel, count.format(hits)],
                ['NDCG@10', ndcg.toFixed(5)],
                [videosLabel, count.format(unique)],
              ].map(([label, value]) => (
                <TableCell
                  key={label}
                  className="text-right max-md:col-span-2 max-md:self-end max-md:pb-0"
                >
                  <span
                    aria-hidden="true"
                    className="block text-xs whitespace-normal text-muted-foreground md:hidden"
                  >
                    {label}
                  </span>
                  {value}
                </TableCell>
              ))}
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

export function SampleResults({ ko }: { ko: boolean }) {
  const count = new Intl.NumberFormat(ko ? 'ko-KR' : 'en-US')
  return (
    <Table
      className="mt-3"
      aria-label={ko ? 'KuaiRand 소표본별 적중 수' : 'Hits by KuaiRand sample'}
    >
      <TableHeader>
        <TableRow>
          <TableHead scope="col" className="text-right">
            {ko ? '시청 건수 / 시드' : 'Watches / seed'}
          </TableHead>
          <TableHead scope="col" className="text-right">
            {ko ? '평가 인원' : 'Viewers'}
          </TableHead>
          <TableHead scope="col" className="text-right">
            {ko ? '7일 인기순 적중 수' : '7-day popularity hits'}
          </TableHead>
          <TableHead scope="col" className="text-right">
            {ko ? 'PCTM 적중 수' : 'PCTM hits'}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {reference.samples.map(({ events, seed, evaluated, popularHits, pctmHits }) => (
          <TableRow key={`${events}-${seed}`}>
            <TableHead scope="row" className="text-right">
              {count.format(events)} / {seed}
            </TableHead>
            <TableCell className="text-right">{count.format(evaluated)}</TableCell>
            <TableCell className="text-right">{count.format(popularHits)}</TableCell>
            <TableCell className="text-right">{count.format(pctmHits)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

export function HoldoutResults({ ko }: { ko: boolean }) {
  const count = new Intl.NumberFormat(ko ? 'ko-KR' : 'en-US')
  const sizes = ['full', '5000', '50000'] as const
  return (
    <Table className="mt-3" aria-label={ko ? '5월 6~8일 추천 품질' : 'May 6–8 ranking quality'}>
      <TableHeader>
        <TableRow>
          {[
            ko ? '시청 건수 / 시드' : 'Watches / seed',
            ko ? '개인화' : 'Personalized',
            ko ? '평가 인원' : 'Eligible',
            ko ? '인기순 NDCG' : 'Popular NDCG',
            'PCTM NDCG',
            ko ? '차이의 95% 구간' : '95% interval for difference',
          ].map((label) => (
            <TableHead scope="col" key={label} className="text-right">
              {label}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {sizes.map((size) =>
          holdout.test[size].map((row) => {
            const baseline = size === 'full' ? row.baselines.day : row.baselines.week
            return (
              <TableRow key={`${size}-${row.seed}`}>
                <TableHead scope="row" className="text-right">
                  {count.format(row.events)}
                  {row.seed === null ? '' : ` / ${row.seed}`}
                </TableHead>
                <TableCell className="text-right">{count.format(row.personalized)}</TableCell>
                <TableCell className="text-right">{count.format(row.eligible)}</TableCell>
                <TableCell className="text-right">{baseline.ndcg.toFixed(5)}</TableCell>
                <TableCell className="text-right">{row.pctm.ndcg.toFixed(5)}</TableCell>
                <TableCell className="text-right">
                  {row.difference95.map((n) => n.toFixed(5)).join(' ~ ')}
                </TableCell>
              </TableRow>
            )
          }),
        )}
      </TableBody>
    </Table>
  )
}
