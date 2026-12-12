import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.tsx'

const methods = [
  ['7-day popularity', '1,150', '5.99%', '0.03067', '21'],
  ['24-hour popularity', '1,139', '5.94%', '0.02632', '20'],
  ['Last video transition', '838', '4.37%', '0.02277', '3,647'],
  ['Personalized · PCTM approximation', '1,448', '7.55%', '0.03921', '1,659'],
  ['Personalized · demo filter', '1,469', '7.66%', '0.04000', '823'],
]

export default function Results() {
  return (
    <Table aria-label="Offline next-watch prediction for 19,183 returning viewers">
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Method</TableHead>
          {['Hits', 'Hit@10', 'NDCG@10', 'Distinct videos'].map((label) => (
            <TableHead scope="col" className="text-right" key={label}>
              {label}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {methods.map(([label, hits, rate, rank, videos]) => (
          <TableRow key={label}>
            <TableCell>{label}</TableCell>
            <TableCell className="text-right">{hits}</TableCell>
            <TableCell className="text-right">
              <strong>{rate}</strong>
            </TableCell>
            <TableCell className="text-right">{rank}</TableCell>
            <TableCell className="text-right">{videos}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
