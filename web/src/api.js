import { useEffect, useRef, useState } from 'react'

export async function api(pathname, opts = {}) {
  const res = await fetch(pathname, {
    headers: { 'content-type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  })
  return res.json()
}

export async function uploadDoc(file) {
  const fd = new FormData()
  fd.append('file', file)
  const res = await fetch('/api/vision/upload', { method: 'POST', body: fd })
  return res.json()
}

// Subscribe to the live SSE stream. Calls onEvent for every decoded event.
export function useEventStream(onEvent) {
  const handler = useRef(onEvent)
  handler.current = onEvent
  const [connected, setConnected] = useState(false)
  useEffect(() => {
    const es = new EventSource('/events')
    es.onopen = () => setConnected(true)
    es.onerror = () => setConnected(false)
    es.onmessage = (e) => {
      try {
        handler.current(JSON.parse(e.data))
      } catch {
        /* ignore keep-alives */
      }
    }
    return () => es.close()
  }, [])
  return connected
}

// Poll a JSON endpoint on an interval.
export function usePoll(pathname, intervalMs, deps = []) {
  const [data, setData] = useState(null)
  useEffect(() => {
    let alive = true
    const tick = async () => {
      try {
        const d = await api(pathname)
        if (alive) setData(d)
      } catch {
        /* ignore */
      }
    }
    tick()
    const id = setInterval(tick, intervalMs)
    return () => {
      alive = false
      clearInterval(id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return data
}
