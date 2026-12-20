import { readFileSync } from 'node:fs'
import { operations } from './api/operations.ts'
import { listen } from './api/listen.ts'
import { createApp } from './api/app.ts'
import { openHttpSqlite } from './api/sqlite.ts'
import { loadEngine, parseProfile } from './runtime/engine.ts'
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
if (!Number.isInteger(port) || port < 0 || !PORT.trim() || port > 65535)
  throw new Error('Invalid PORT')
process.umask(0o077)
const engine = loadEngine(
  readFileSync(new URL('./engine/dist/engine_bg.wasm', import.meta.url)),
  parseProfile(process.env['PCTM_PROFILE']),
)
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
const ops = operations(store.ready, Number(process.env['MAX_IN_FLIGHT'] ?? 1024))
const app = createApp({
  middleware: ops.middleware,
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
function report() {
  const summary = ops.snapshot()
  if (summary.completed || summary.active || summary.rejected || summary.unready)
    process.stdout.write(JSON.stringify(summary) + '\n')
}
const reporting = setInterval(report, 60_000)
reporting.unref()
server.once('listening', () => {
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing TCP address')
  process.stdout.write(`OpenRecommender listening on ${hostname}:${address.port}\n`)
})
async function closeStorage() {
  try {
    await refresh
    if (jobs !== store) await jobs.close()
  } finally {
    await store.close()
  }
}

let stopping = false
function stop() {
  if (stopping) return
  stopping = true
  clearInterval(timer)
  clearInterval(reporting)
  const idle = ops.drain()
  const force = setTimeout(() => {
    process.stderr.write('Shutdown deadline exceeded. Pending requests may need retry.\n')
    process.exit(1)
  }, 9500)
  force.unref()
  // An incomplete HTTP request must not keep the process open indefinitely.
  const deadline = setTimeout(() => {
    if ('closeAllConnections' in server) server.closeAllConnections()
  }, 8000)
  deadline.unref()
  server.close(() => {
    clearTimeout(deadline)
    void idle
      .then(closeStorage)
      .catch(() => {
        process.stderr.write('Could not finish server shutdown.\n')
        process.exitCode = 1
      })
      .finally(() => {
        report()
        clearTimeout(force)
      })
  })
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
