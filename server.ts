import { readFileSync } from 'node:fs'
import { listen } from './api/listen.ts'
import { createApp } from './api/app.ts'
import { openHttpSqlite } from './api/sqlite.ts'
import { loadEngine } from './runtime/engine.ts'
import { training } from './api/training.ts'

const {
  API_KEY: apiKey,
  ADMIN_KEY: adminKey,
  DATABASE_URL: url,
  DB_PATH: path = 'recommender.sqlite',
  HOST: hostname = '127.0.0.1',
  PORT = '8787',
} = process.env
if (!apiKey) throw new Error('Set API_KEY before starting the server')
const port = Number(PORT)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT')
process.umask(0o077)
const engine = loadEngine(readFileSync(new URL('./engine/dist/engine_bg.wasm', import.meta.url)))
async function openStore() {
  if (url === undefined) return openHttpSqlite({ path, engine })
  const { openNetwork } = await import('./api/network.ts')
  try {
    return await openNetwork({ url, engine })
  } catch {
    // A driver exception can include credentials or SQL parameters.
    throw new Error(
      'Cannot open DATABASE_URL. Check the engine, address, credentials, TLS and schema permissions.',
    )
  }
}
const store = await openStore()
const jobs = url === undefined && path === ':memory:' ? store : training(path, url)
const app = createApp({
  store: { ...store, train: (now) => jobs.train(now) },
  apiKey,
  ...(adminKey === undefined ? {} : { adminKey }),
})
async function maintain() {
  try {
    await jobs.maintain(Date.now())
  } catch {
    throw new Error('Database maintenance failed')
  }
}
await maintain()
let refresh: Promise<void> | undefined
const timer = setInterval(() => {
  if (refresh) return
  refresh = maintain()
    .catch(() => {
      process.stderr.write('Scheduled refresh failed. The next refresh will retry.\n')
    })
    .finally(() => {
      refresh = undefined
    })
}, 3_600_000)
timer.unref()

const server = listen(app, hostname, port)
server.once('listening', () => {
  process.stdout.write(`OpenRecommender listening on ${hostname}:${port}\n`)
})
function stop() {
  clearInterval(timer)
  server.close(() => {
    void Promise.resolve(refresh)
      .then(() => (jobs === store ? undefined : jobs.close()))
      .then(() => store.close())
      .catch(() => {
        process.stderr.write('Could not close the database.\n')
        process.exitCode = 1
      })
  })
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
