import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { timingSafeEqual } from 'hono/utils/buffer'
import * as input from './input.ts'
import { ApiError, type Store } from './store.ts'

interface Access {
  store: Store
  scope: 'api' | 'admin'
}

interface Local {
  store: Store
  apiKey: string
  adminKey?: string
  middleware?: MiddlewareHandler
}

type Authenticate = (token: string) => Access | undefined | Promise<Access | undefined>
type Options = (Local | { authenticate: Authenticate }) & { now?: () => number }
type Env = { Variables: { store: Store; requestId: string } }

const tokenPattern = /^[a-z0-9._~+/-]+=*$/i

function localAuth({ store, apiKey, adminKey }: Local): Authenticate {
  if (
    !tokenPattern.test(apiKey) ||
    apiKey === adminKey ||
    (adminKey !== undefined && !tokenPattern.test(adminKey))
  ) {
    throw new Error('Set distinct, valid bearer tokens for API and admin access')
  }
  return async (token) => {
    if (await timingSafeEqual(apiKey, token)) return { store, scope: 'api' }
    if (adminKey && (await timingSafeEqual(adminKey, token))) return { store, scope: 'admin' }
    return undefined
  }
}

function cap(maxSize: number) {
  return bodyLimit({
    maxSize,
    onError: () => {
      throw new ApiError('payload_too_large')
    },
  })
}

export function createApp(options: Options) {
  const app = new Hono<Env>()
  const now = options.now ?? Date.now
  const authenticate = 'authenticate' in options ? options.authenticate : localAuth(options)

  app.use('*', async (c, next) => {
    c.set('requestId', crypto.randomUUID())
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Cache-Control', 'private, no-store')
    await next()
  })
  if ('middleware' in options) app.use('*', options.middleware)
  app.use('*', async (c, next) => {
    const authorization = c.req.header('Authorization')
    const token = authorization?.replace(/^Bearer +/i, '')
    if (!token || token === authorization || !tokenPattern.test(token))
      throw new ApiError('unauthorized')
    const access = await authenticate(token)
    if (!access) throw new ApiError('unauthorized')
    if (access.scope !== (c.req.path.startsWith('/admin/') ? 'admin' : 'api'))
      throw new ApiError('forbidden')
    c.set('store', access.store)
    await next()
  })
  app.use('/v1/*', cap(8192))
  app.use('/admin/*', cap(1024 * 1024))

  app.onError((error, c) => {
    const failure = error instanceof ApiError ? error : new ApiError('unavailable')
    if (failure.status === 401) c.header('WWW-Authenticate', 'Bearer')
    return c.json(
      { requestId: c.var.requestId, code: failure.code, resetAt: failure.resetAt },
      failure.status,
    )
  })
  app.notFound((c) => {
    const allowed = app.routes
      .filter((route) => route.path === c.req.path && route.method !== 'ALL')
      .map((route) => route.method)
    if (!allowed.length) return c.json({ requestId: c.var.requestId, code: 'not_found' }, 404)
    if (allowed.includes('GET')) allowed.push('HEAD')
    c.header('Allow', allowed.join(', '))
    return c.json({ requestId: c.var.requestId, code: 'method_not_allowed' }, 405)
  })

  app.post('/v1/events', async (c) => {
    const { duplicate } = await c.var.store.track(await input.interaction(c.req), now())
    return c.json({ requestId: c.var.requestId, duplicate }, duplicate ? 200 : 201)
  })
  app.post('/v1/recommendations', async (c) => {
    const result = await c.var.store.recommend(await input.query(c.req), now())
    return c.json({ requestId: c.var.requestId, ...result })
  })
  app.put('/admin/seed', async (c) => {
    await c.var.store.seed(await input.seed(c.req), now())
    return c.json({ requestId: c.var.requestId })
  })
  app.post('/admin/items/block', async (c) => {
    await c.var.store.block(await input.id(c.req, 'itemId'), now())
    return c.json({ requestId: c.var.requestId })
  })
  app.post('/admin/users/delete', async (c) => {
    await c.var.store.deleteUser(await input.id(c.req, 'userId'), now())
    return c.json({ requestId: c.var.requestId })
  })
  app.post('/admin/train', async (c) => {
    const result = await c.var.store.train(now())
    return c.json({ requestId: c.var.requestId, ...result })
  })
  app.delete('/admin/model', async (c) => {
    await c.var.store.disableModel()
    return c.json({ requestId: c.var.requestId })
  })
  app.get('/admin/status', async (c) => {
    const result = await c.var.store.status(now())
    return c.json({ requestId: c.var.requestId, ...result })
  })
  return app
}
