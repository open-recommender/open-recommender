import type { HonoRequest } from 'hono'
import { ApiError, type Query, type InteractionEvent } from './store.ts'

const encoder = new TextEncoder()

function invalid(): never {
  throw new ApiError('invalid_request')
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readJson(req: HonoRequest): Promise<unknown> {
  if (req.header('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    throw new ApiError('unsupported_media_type')
  }
  const bytes = await req.arrayBuffer()
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return invalid()
  }
}

function fields(value: unknown, allowed: string[]) {
  if (!isObject(value) || Object.keys(value).some((key) => !allowed.includes(key))) invalid()
  return value
}

function identifier(value: unknown) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.includes('\0') ||
    !value.isWellFormed() ||
    // A well-formed UTF-16 code unit needs at most three UTF-8 bytes.
    (value.length * 3 > 128 && encoder.encode(value).length > 128)
  ) {
    invalid()
  }
  return value
}

const instant =
  /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i

export function timestamp(value: unknown) {
  if (typeof value !== 'string') invalid()
  const date = instant.exec(value)?.[1]
  const time = Date.parse(value)
  if (!date || !Number.isFinite(time) || !new Date(date).toISOString().startsWith(date)) {
    throw new ApiError('invalid_timestamp')
  }
  return time
}

export async function interaction(req: HonoRequest): Promise<InteractionEvent> {
  return parseInteraction(await readJson(req))
}

export function parseInteraction(value: unknown): InteractionEvent {
  const event = fields(value, ['eventId', 'userId', 'itemId', 'occurredAt'])
  return {
    eventId: identifier(event['eventId']),
    userId: identifier(event['userId']),
    itemId: identifier(event['itemId']),
    occurredAt: timestamp(event['occurredAt']),
  }
}

export async function query(req: HonoRequest): Promise<Query> {
  const params = fields(await readJson(req), ['userId', 'limit'])
  const limit = params['limit'] === undefined ? 10 : params['limit']
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50) invalid()
  const key = req.header('Idempotency-Key')
  if (key !== undefined && !/^[\x21-\x2b\x2d-\x7e]{1,128}$/.test(key)) invalid()
  return { userId: identifier(params['userId']), limit, key }
}

export async function id(req: HonoRequest, field: 'itemId' | 'userId') {
  return identifier(fields(await readJson(req), [field])[field])
}

export async function seed(req: HonoRequest) {
  const items = fields(await readJson(req), ['items'])['items']
  if (!Array.isArray(items) || items.length > 1000) invalid()
  const ids = items.map(identifier)
  if (new Set(ids).size !== ids.length) invalid()
  return ids
}
