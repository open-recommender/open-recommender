import { useEffect, useState } from 'react'
import engineUrl from '../../../engine/dist/engine_bg.wasm?url'
import { loadEngine } from '../../../runtime/engine.ts'
import { example } from './demo.ts'
import { readSnapshot } from './snapshot.ts'

let pending: Promise<ReturnType<typeof loadEngine>> | undefined

export function loadBrowserEngine() {
  pending ??= resource(engineUrl)
    .then((response) => response.arrayBuffer())
    .then((bytes) => loadEngine(bytes))
  return pending
}

async function loadDemo(snapshot: boolean, ko: boolean) {
  const [engine, data] = await Promise.all([
    loadBrowserEngine(),
    snapshot
      ? resource('/demo.json').then(async (response) => readSnapshot(await response.json(), ko))
      : undefined,
  ])
  return { engine, data: data ?? example(engine, ko) }
}

async function resource(path: string) {
  const response = await fetch(path)
  if (!response.ok) throw new Error(`Unable to read ${path}`)
  return response
}

export type Session = Awaited<ReturnType<typeof loadDemo>>

export function useDemo(snapshot: boolean, ko: boolean) {
  const [session, setSession] = useState<Session>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    async function start() {
      try {
        const data = await loadDemo(snapshot, ko)
        if (active) setSession(data)
      } catch {
        if (active) setFailed(true)
      }
    }
    void start()
    return () => {
      active = false
    }
  }, [snapshot, ko])
  return { session, failed }
}
