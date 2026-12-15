import { readFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { openSqlite } from './sqlite.ts'
import { loadEngine, parseProfile } from '../runtime/engine.ts'

const input: unknown = workerData
if (
  typeof input !== 'object' ||
  input === null ||
  !('path' in input) ||
  typeof input.path !== 'string' ||
  !('url' in input) ||
  (input.url !== undefined && typeof input.url !== 'string') ||
  !('now' in input) ||
  typeof input.now !== 'number' ||
  !('action' in input) ||
  (input.action !== 'train' && input.action !== 'maintain')
)
  throw new Error('Invalid training job')
const job = { path: input.path, url: input.url, now: input.now, action: input.action }
const engine = loadEngine(
  readFileSync(new URL('../engine/dist/engine_bg.wasm', import.meta.url)),
  parseProfile(process.env['PCTM_PROFILE']),
)
const store =
  job.url === undefined
    ? openSqlite({ path: job.path, engine })
    : await (await import('./network.ts')).openNetwork({ url: job.url, engine })
try {
  let result: { modelVersion: string | null } | undefined
  if (job.action === 'train') result = await store.train(job.now)
  else await store.maintain(job.now)
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node worker ports do not use origins.
  parentPort?.postMessage({ result })
} finally {
  await store.close()
}
