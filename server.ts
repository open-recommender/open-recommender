import { readFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { createApp } from './api/app.ts'
import { openSqlite } from './api/sqlite.ts'
import { loadEngine } from './runtime/engine.ts'

const {
  API_KEY: apiKey,
  ADMIN_KEY: adminKey,
  DB_PATH: path = 'recommender.sqlite',
  HOST: hostname = '127.0.0.1',
  PORT = '8787',
} = process.env
if (!apiKey) throw new Error('Set API_KEY before starting the server')
const port = Number(PORT)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT')
process.umask(0o077)
const engine = loadEngine(readFileSync(new URL('./engine/dist/engine_bg.wasm', import.meta.url)))
const store = openSqlite({ path, engine })
const app = createApp({ store, apiKey, ...(adminKey === undefined ? {} : { adminKey }) })
store.maintain(Date.now())

const timer = setInterval(() => {
  try {
    store.maintain(Date.now())
  } catch {
    process.stderr.write('Scheduled refresh failed. The next refresh will retry.\n')
  }
}, 3_600_000)
timer.unref()

const server = serve({ fetch: app.fetch, port, hostname }, () => {
  process.stdout.write(`OpenRecommender listening on ${hostname}:${port}\n`)
})
function stop() {
  clearInterval(timer)
  server.close(() => {
    store.close()
  })
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
