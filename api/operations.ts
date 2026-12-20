import type { MiddlewareHandler } from 'hono'
import { ApiError } from './store.ts'

// A timed-out driver call still owns its connection. Do not start another until it settles.
function readiness(probe: () => boolean | Promise<boolean>, timeout: number) {
  let result: Promise<boolean> | undefined
  let expires = 0
  return () => {
    if (result && performance.now() < expires) return result
    expires = Infinity
    const deadline = performance.now() + timeout
    const expired = Promise.withResolvers<boolean>()
    const timer = setTimeout(() => {
      expired.resolve(false)
    }, timeout)
    const sample = Promise.resolve()
      .then(probe)
      .then((ok) => ok && performance.now() < deadline)
      .catch(() => false)
      .finally(() => {
        clearTimeout(timer)
        expires = performance.now() + 1000
      })
    result = Promise.race([sample, expired.promise])
    return result
  }
}

function interval() {
  return {
    completed: 0,
    clientErrors: 0,
    serverErrors: 0,
    rejected: 0,
    slow: 0,
    maxMs: 0,
    peak: 0,
    unready: 0,
  }
}

export function operations(probe: () => boolean | Promise<boolean>, limit: number, timeout = 1000) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid MAX_IN_FLIGHT')
  const ready = readiness(probe, timeout)
  const idle = Promise.withResolvers<undefined>()
  let draining = false
  let active = 0
  let counts = interval()

  function finish(start: number, status: number) {
    active--
    if (draining && !active) idle.resolve(undefined)
    const elapsed = Math.ceil(performance.now() - start)
    counts.completed++
    if (status >= 500) counts.serverErrors++
    else if (status >= 400) counts.clientErrors++
    if (elapsed >= 1000) counts.slow++
    counts.maxMs = Math.max(counts.maxMs, elapsed)
  }

  async function available() {
    const ok = await ready()
    return ok && !draining
  }

  const middleware: MiddlewareHandler = async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD') {
      if (c.req.path === '/livez') return c.body(null, 204)
      if (c.req.path === '/readyz') {
        if (!draining && (await available())) return c.body(null, 204)
        counts.unready++
        return c.body(null, 503)
      }
    }
    if (draining || active >= limit) {
      counts.rejected++
      c.header('Retry-After', '1')
      throw new ApiError('unavailable')
    }
    const start = performance.now()
    active++
    counts.peak = Math.max(counts.peak, active)
    try {
      await next()
      return c.res
    } finally {
      finish(start, c.res.status)
    }
  }
  return {
    middleware,
    drain() {
      draining = true
      if (!active) idle.resolve(undefined)
      return idle.promise
    },
    snapshot() {
      const summary = { event: 'http', ...counts, active }
      counts = { ...interval(), peak: active }
      return summary
    },
  }
}
