export interface Options {
  baseUrl: string
  apiKey: string
  fetch?: typeof fetch
  timeoutMs?: number
}

export class RecommendationError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId?: string
  readonly resetAt?: string

  constructor(status: number, body: unknown) {
    const detail = object(body)
    const code = typeof detail?.['code'] === 'string' ? detail['code'] : 'invalid_response'
    super(`OpenRecommender request failed (${status}, ${code})`)
    this.name = 'RecommendationError'
    this.code = code
    this.status = status
    if (typeof detail?.['requestId'] === 'string') this.requestId = detail['requestId']
    if (typeof detail?.['resetAt'] === 'string') this.resetAt = detail['resetAt']
  }
}
function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function endpoint(base: string) {
  const url = new URL(base)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && local))
  ) {
    throw new TypeError('Use HTTPS or loopback HTTP for the server URL')
  }
  return url.href.replace(/\/$/u, '')
}

/** Server-side client. A single automatic retry reuses the original event or request key. */
export class OpenRecommender {
  readonly #base: string
  readonly #token: string
  readonly #fetch: typeof fetch
  readonly #timeout: number

  constructor({ apiKey, baseUrl, fetch: send = globalThis.fetch, timeoutMs = 5000 }: Options) {
    if (!apiKey.trim()) throw new TypeError('Missing API key')
    this.#base = endpoint(baseUrl)
    this.#token = apiKey
    this.#fetch = send
    this.#timeout = timeoutMs
  }

  async track(
    userId: string,
    itemId: string,
    options: { eventId?: string; occurredAt?: string } = {},
  ) {
    if (Object.keys(options).some((key) => key !== 'eventId' && key !== 'occurredAt')) {
      throw new TypeError('Only eventId and occurredAt are valid track options')
    }
    const { eventId = crypto.randomUUID(), occurredAt = new Date().toISOString() } = options
    const result = await this.#send('events', { eventId, occurredAt, userId, itemId })
    const duplicate = result['duplicate']
    if (typeof duplicate !== 'boolean') throw new RecommendationError(502, null)
    return { eventId, duplicate }
  }

  async recommend(
    userId: string,
    options: { limit?: number; idempotencyKey?: string } = {},
  ): Promise<string[]> {
    for (const key of Object.keys(options)) {
      if (!['limit', 'idempotencyKey'].includes(key))
        throw new TypeError(`Unknown recommendation option "${key}". Use limit or idempotencyKey.`)
    }
    const { limit = 10, idempotencyKey = crypto.randomUUID() } = options
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      throw new RangeError('limit must be an integer from 1 to 50')
    const result = await this.#send('recommendations', { userId, limit }, idempotencyKey)
    const items = result['items']
    if (
      !Array.isArray(items) ||
      !items.every((id: unknown): id is string => typeof id === 'string') ||
      items.length > limit
    )
      throw new RecommendationError(502, null)
    return items
  }

  async #send(path: string, payload: object, key?: string) {
    const headers = new Headers({
      Authorization: `Bearer ${this.#token}`,
      'Content-Type': 'application/json',
    })
    if (key !== undefined) headers.set('Idempotency-Key', key)
    const body = JSON.stringify(payload)
    const request = async () => {
      const response = await this.#fetch(`${this.#base}/v1/${path}`, {
        method: 'POST',
        redirect: 'error',
        body,
        headers,
        signal: AbortSignal.timeout(this.#timeout),
      })
      const data: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new RecommendationError(response.status, data)
      const result = object(data)
      if (!result) throw new RecommendationError(502, null)
      return result
    }
    try {
      return await request()
    } catch (error) {
      if (!transient(error)) throw error
      await new Promise((resolve) => setTimeout(resolve, 100))
      return request()
    }
  }
}

function transient(error: unknown) {
  if (error instanceof RecommendationError) return [502, 503, 504].includes(error.status)
  return (
    error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError')
  )
}
