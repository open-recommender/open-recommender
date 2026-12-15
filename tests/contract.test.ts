import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parse } from 'yaml'
import { createApp } from '../api/app.ts'
import { openSqlite } from '../api/sqlite.ts'
import { loadEngine } from '../runtime/engine.ts'

type Mapping = Record<string, unknown>
function isMapping(value: unknown): value is Mapping {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function object(value: unknown): Mapping {
  assert.ok(isMapping(value), 'Expected an OpenAPI object')
  return value
}

const spec = object(parse(readFileSync(new URL('../openapi.yaml', import.meta.url), 'utf8')))
const paths = object(spec['paths'])
const engine = loadEngine(readFileSync(new URL('../engine/dist/engine_bg.wasm', import.meta.url)))
const apiKey = crypto.randomUUID()
const adminKey = crypto.randomUUID()

function resolve(value: unknown): Mapping {
  const node = object(value)
  const ref = node['$ref']
  if (ref === undefined) return node
  assert.ok(typeof ref === 'string' && ref.startsWith('#/components/'))
  return ref
    .slice(2)
    .split('/')
    .reduce<Mapping>((parent, key) => object(parent[key]), spec)
}

function jsonContent(value: unknown) {
  return object(object(resolve(value)['content'])['application/json'])
}

function declaredRoutes() {
  return Object.entries(paths).flatMap(([path, operations]) =>
    Object.entries(object(operations)).map(([method, definition]) => ({
      path,
      method: method.toUpperCase(),
      operation: object(definition),
    })),
  )
}

async function checkResponse(response: Response, operation: Mapping, expected: number) {
  assert.equal(response.status, expected)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.match(response.headers.get('content-type') ?? '', /^application\/json/)
  const declaration = object(operation['responses'])[String(expected)]
  const schema = resolve(jsonContent(declaration)['schema'])
  const required = schema['required']
  assert.ok(Array.isArray(required))
  const body = object(await response.json())
  for (const key of required) {
    assert.ok(typeof key === 'string' && Object.hasOwn(body, key))
  }
  const properties = object(schema['properties'])
  for (const key of Object.keys(body)) assert.ok(Object.hasOwn(properties, key), key)
  const id = body['requestId']
  assert.ok(typeof id === 'string')
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  return body
}

function operationName({ method, path }: { method: string; path: string }) {
  return method + ' ' + path
}

await test('OpenAPI and Hono expose exactly the same operations', () => {
  const app = createApp({ authenticate: () => undefined })
  const routed = app.routes.filter(({ method }) => method !== 'ALL')
  assert.deepEqual(
    declaredRoutes().map(operationName).toSorted(),
    routed.map(operationName).toSorted(),
  )
})

await Promise.all(
  declaredRoutes().map(({ method, path, operation }) =>
    test(
      operationName({ method, path }) + ' accepts the example and enforces key scope',
      async (t) => {
        const store = openSqlite({ engine, path: ':memory:' })
        t.after(store.close)
        const app = createApp({
          store,
          apiKey,
          adminKey,
          now: () => Date.parse('2026-12-13T00:00:00Z'),
        })
        const admin = path.startsWith('/admin/')
        const scope = admin ? 'AdminKey' : 'ApiKey'
        assert.deepEqual(operation['security'] ?? spec['security'], [{ [scope]: [] }])
        const request = operation['requestBody']
        const payload =
          request === undefined ? {} : { body: JSON.stringify(jsonContent(request)['example']) }
        function send(key: string) {
          return app.request(path, {
            method,
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
            ...payload,
          })
        }

        const unauthorized = await send('unknown')
        assert.equal(unauthorized.headers.get('www-authenticate'), 'Bearer')
        assert.equal((await checkResponse(unauthorized, operation, 401))['code'], 'unauthorized')
        const forbidden = await send(admin ? apiKey : adminKey)
        assert.equal((await checkResponse(forbidden, operation, 403))['code'], 'forbidden')

        const key = admin ? adminKey : apiKey
        const headers = { Authorization: 'Bearer ' + key }
        const wrong = await app.request(path, { method: 'PATCH', headers })
        assert.equal(wrong.status, 405)
        assert.equal(wrong.headers.get('allow'), method === 'GET' ? 'GET, HEAD' : method)
        assert.match(await wrong.text(), /"code":"method_not_allowed"/u)
        if (request !== undefined) {
          const plain = await app.request(path, { method, headers, body: '{}' })
          assert.equal(
            (await checkResponse(plain, operation, 415))['code'],
            'unsupported_media_type',
          )
        }
        const success = await send(key)
        if (path === '/v1/events') {
          assert.equal((await checkResponse(success, operation, 201))['duplicate'], false)
          assert.equal((await checkResponse(await send(key), operation, 200))['duplicate'], true)
        } else {
          await checkResponse(success, operation, 200)
        }
      },
    ),
  ),
)

void test('v1 keeps the original HTTP operations', () => {
  const routes = new Map(
    declaredRoutes().map((route) => [operationName(route), route.operation['operationId']]),
  )
  for (const [route, id] of Object.entries({
    'POST /v1/events': 'track',
    'POST /v1/recommendations': 'recommend',
    'PUT /admin/seed': 'replaceSeed',
    'POST /admin/items/block': 'blockItem',
    'POST /admin/users/delete': 'deleteUser',
    'POST /admin/train': 'train',
    'DELETE /admin/model': 'disableModel',
    'GET /admin/status': 'getStatus',
  }))
    assert.equal(routes.get(route), id, route)
})
