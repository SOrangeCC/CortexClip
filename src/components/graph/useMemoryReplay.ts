import { useCallback, useEffect, useState } from 'react'
import type { ReplayStep } from '../../lib/memoryReplayPath'

export interface MemoryReplay {
  steps: ReplayStep[]
  index: number
  playing: boolean
  details: boolean
  finished: boolean
  togglePlay: () => void
  seek: (index: number) => void
  toggleDetails: () => void
  stop: () => void
}

type Session = Pick<MemoryReplay, 'steps' | 'index' | 'playing' | 'details' | 'finished'>
const STATION_MS = 4500

export function useMemoryReplay(route: ReplayStep[], onStation: (id: number) => void) {
  // Freeze the chosen path so a recording tick cannot reorder stations during playback.
  const [session, setSession] = useState<Session | null>(null)
  const stop = useCallback(() => setSession(null), [])
  const pause = useCallback(() => {
    setSession(current => current?.playing ? { ...current, playing: false } : current)
  }, [])
  const start = () => {
    if (route.length >= 2) setSession({ steps: route, index: 0, playing: true, details: false, finished: false })
  }
  const stationId = session?.steps[session.index].event.event_id
  useEffect(() => {
    if (stationId !== undefined) onStation(stationId)
  }, [stationId, onStation])

  useEffect(() => {
    if (!session?.playing) return
    const dialog = window.frameElement?.closest('dialog')
    const checkVisibility = () => { if (document.hidden || (dialog && !dialog.open)) pause() }
    checkVisibility()
    document.addEventListener('visibilitychange', checkVisibility)
    dialog?.addEventListener('close', pause)
    const timer = window.setTimeout(() => {
      setSession(current => {
        if (current !== session) return current
        const next = current.index + 1
        return next === current.steps.length
          ? { ...current, finished: true, playing: false }
          : { ...current, index: next }
      })
    }, STATION_MS)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', checkVisibility)
      dialog?.removeEventListener('close', pause)
    }
  }, [session, pause])

  const playback: MemoryReplay | null = session && {
    ...session, stop,
    seek(index) {
      setSession(current => {
        if (!current || index < 0 || index >= current.steps.length) return current
        return { ...current, index, playing: false, finished: false, details: false }
      })
    },
    togglePlay() {
      setSession(current => current && {
        ...current, index: current.finished ? 0 : current.index,
        playing: !current.playing, details: false, finished: false,
      })
    },
    toggleDetails() {
      setSession(current => current && { ...current, details: !current.details, playing: false })
    },
  }
  return { playback, start, stop, pause }
}
