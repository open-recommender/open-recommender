import { Worker } from 'node:worker_threads'
import { ApiError } from './store.ts'

export function training(path: string, url: string | undefined) {
  let active: Promise<{ modelVersion: string | null } | undefined> | undefined
  function run(action: 'train' | 'maintain', now: number) {
    if (active) throw new ApiError('unavailable')
    const job = new Worker(new URL('./training-worker.ts', import.meta.url), {
      workerData: { path, url, action, now },
    })
    active = new Promise<{ modelVersion: string | null } | undefined>((resolve, reject) => {
      let result: { modelVersion: string | null } | undefined
      job.on('message', (message: { result: typeof result }) => {
        result = message.result
      })
      job.once('error', () => {
        reject(new ApiError('unavailable'))
      })
      job.once('exit', (code) => {
        if (code !== 0 || (action === 'train' && result === undefined))
          reject(new ApiError('unavailable'))
        else resolve(result)
      })
    }).finally(() => {
      active = undefined
    })
    return active
  }
  return {
    async train(now: number) {
      const result = await run('train', now)
      if (!result) throw new ApiError('unavailable')
      return result
    },
    async maintain(now: number) {
      await run('maintain', now)
    },
    async close() {
      await active
    },
  }
}
