import { createAdaptorServer } from '@hono/node-server'
import type { createApp } from './app.ts'

export function listen(app: ReturnType<typeof createApp>, hostname: string, port: number) {
  const server = createAdaptorServer({ fetch: app.fetch })
  // Allow a burst of 1,000 pending connections where the OS permits it.
  server.listen({ host: hostname, port, backlog: 2048 })
  return server
}
