import type { Engine } from '../runtime/engine.ts'

export const DAY = 86_400_000
export const RETENTION = 28 * DAY

export interface InteractionEvent {
  userId: string
  eventId: string
  itemId: string
  occurredAt: number
}

export interface Query {
  userId: string
  limit: number
  key: string | undefined
}

export type Recommendation = ReturnType<Engine['rank']> & { modelVersion: string | null }

interface Usage {
  events: number
  recommendations: number
  items: number
}

export type Limits = Partial<Usage>

export interface Status {
  personalized: boolean
  modelVersion: string | null
  trainedAt: string | null
  usage: Usage
}

type Result<T> = T | Promise<T>

// A store is always bound to exactly one authenticated project.
export interface Store {
  track(event: InteractionEvent, now: number): Result<{ duplicate: boolean }>
  recommend(query: Query, now: number): Result<Recommendation>
  seed(items: string[], now: number): Result<void>
  block(itemId: string, now: number): Result<void>
  deleteUser(userId: string, now: number): Result<void>
  train(now: number): Result<{ modelVersion: string | null }>
  disableModel(): Result<void>
  status(now: number): Result<Status>
}

const statuses = {
  invalid_request: 400,
  invalid_timestamp: 400,
  unauthorized: 401,
  forbidden: 403,
  user_deleted: 403,
  item_blocked: 403,
  not_found: 404,
  method_not_allowed: 405,
  unsupported_media_type: 415,
  idempotency_conflict: 409,
  payload_too_large: 413,
  quota_exceeded: 429,
  unavailable: 503,
} as const

export class ApiError extends Error {
  readonly code: keyof typeof statuses
  readonly resetAt: string | undefined

  constructor(code: keyof typeof statuses, resetAt?: string) {
    super(code)
    this.code = code
    this.resetAt = resetAt
  }

  get status() {
    return statuses[this.code]
  }
}
