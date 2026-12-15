import { createHash, createHmac } from 'node:crypto'
import { ApiError, type Limits, type InteractionEvent, RETENTION } from './store.ts'

export function validateOptions(id: string, limits: Limits) {
  if (!id || !id.isWellFormed() || id.includes('\0')) throw new Error('Invalid project ID')
  for (const cap of Object.values(limits)) {
    if (!Number.isSafeInteger(cap) || cap < 0) throw new Error('Invalid usage limit')
  }
}

export function signWith(secret: string) {
  return (...parts: (number | string | Uint8Array)[]) => {
    const mac = createHmac('sha256', secret)
    const payload = parts.at(-1)
    if (payload instanceof Uint8Array) {
      mac
        .update('binary-v1')
        .update(JSON.stringify(parts.slice(0, -1)))
        .update(payload)
    } else mac.update(JSON.stringify(parts))
    return mac.digest('hex')
  }
}

export function digest(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

export function integer(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new ApiError('unavailable')
  return value
}

export function text(value: unknown) {
  if (typeof value !== 'string') throw new ApiError('unavailable')
  return value
}

export const CLOCK_SKEW = 5 * 60_000

export function month(now: number) {
  return new Date(now).toISOString().slice(0, 7)
}

export function checkQuota(count: number, cap: number | undefined, now: number) {
  if (cap !== undefined && count > cap) {
    const date = new Date(now)
    const reset = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
    throw new ApiError('quota_exceeded', new Date(reset).toISOString())
  }
}

export function eventIdentity(hash: ReturnType<typeof signWith>, event: InteractionEvent) {
  const user = hash('user', event.userId)
  return {
    user,
    key: hash('event', event.eventId),
    fingerprint: hash('payload', user, event.itemId, event.occurredAt),
  }
}

export function duplicate(
  previous: string | undefined,
  fingerprint: string,
  occurredAt: number,
  now: number,
) {
  if (previous !== undefined) {
    if (previous !== fingerprint) throw new ApiError('idempotency_conflict')
    return true
  }
  if (occurredAt <= now - RETENTION || occurredAt > now + CLOCK_SKEW)
    throw new ApiError('invalid_timestamp')
  return false
}
