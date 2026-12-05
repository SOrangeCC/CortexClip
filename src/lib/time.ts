export const timeToSec = (t: string): number => {
  const [h, m, s = '0'] = t.split(':')
  return Number(h) * 3600 + Number(m) * 60 + Number(s)
}

const pad = (n: number): string => String(Math.floor(n)).padStart(2, '0')

export const localClock = (milliseconds: number): string => {
  const date = new Date(milliseconds)
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join(':')
}

export const recordingTime = (event: { time: string; recorded_at?: number }): string => {
  if (event.recorded_at === undefined) return event.time
  const date = new Date(event.recorded_at)
  const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-')
  return day + ' ' + localClock(event.recorded_at)
}

export const secToTime = (sec: number): string => {
  const s = Math.max(0, Math.round(sec))
  return `${pad(s / 3600)}:${pad((s % 3600) / 60)}:${pad(s % 60)}`
}

export const shortTime = (t: string): string => t.slice(0, 5)

export const mmss = (sec: number): string => {
  const s = Math.max(0, Math.round(sec))
  return `${pad(s / 60)}:${pad(s % 60)}`
}

export const minutesBetween = (a: string, b: string): number =>
  Math.max(1, Math.round(Math.abs(timeToSec(b) - timeToSec(a)) / 60))

export const pct = (v: number): string => `${Math.round(v * 100)}%`
