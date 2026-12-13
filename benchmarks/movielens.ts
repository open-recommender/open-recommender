import { createInterface } from 'node:readline'
import { Recommender } from '@open-recommender/core'

function isHistory(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

async function fit(request: object) {
  if (
    !('histories' in request && Array.isArray(request.histories)) ||
    !request.histories.every(isHistory) ||
    !('profile' in request && request.profile === 'ml1m')
  ) {
    throw new Error('Invalid training request')
  }
  return Recommender.fit(request.histories, request.profile)
}

function rank(model: Recommender, request: object) {
  if (
    !('history' in request && isHistory(request.history)) ||
    !('limit' in request && typeof request.limit === 'number')
  ) {
    throw new Error('Invalid ranking request')
  }
  return model.recommendWithScores(request.history, { limit: request.limit })
}

let model: Recommender | undefined
try {
  for await (const line of createInterface({ input: process.stdin })) {
    const request: unknown = JSON.parse(line)
    if (typeof request !== 'object' || !request) throw new Error('Invalid request')
    if (model) process.stdout.write(JSON.stringify(rank(model, request)) + '\n')
    else model = await fit(request)
  }
} finally {
  model?.dispose()
}
