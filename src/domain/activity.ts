import type { Diary, Session } from '../model.ts'
import { stations } from '../state.ts'
import { load } from './equipment.ts'
import { roundedKg } from './stack.ts'
import { monthStart } from './statistics.ts'

export function monthId(at: number) {
  const date = new Date(at)
  return date.getFullYear().toString().padStart(4, '0') + '-' + String(date.getMonth() + 1).padStart(2, '0')
}

// Use local dates like the diary calendar. Elapsed milliseconds do not identify
// the preceding week when a daylight saving change falls within the interval.
function weekNumber(at: number) {
  const date = new Date(at)
  const monday = date.getDate() - ((date.getDay() + 6) % 7)
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), monday) / 604_800_000)
}

function streaks(history: Session[], now: number) {
  const weeks = new Set(history.map((s) => weekNumber(s.startedAt)))
  let longest = 0
  let recent = 0
  let previous = -Infinity
  for (const week of [...weeks].sort((a, b) => a - b)) {
    recent = week === previous + 1 ? recent + 1 : 1
    longest = Math.max(longest, recent)
    previous = week
  }
  // The current week can still be completed.
  return { streak: weekNumber(now) - previous <= 1 ? recent : 0, longest }
}

function interval(from: number, until: number) {
  return { from, until, sessions: 0, sets: 0, tonnage: 0 }
}

export function activity(diary: Diary, month: number, now: number, span: 'month' | 'week') {
  const start = monthStart(month)
  const end = monthStart(month, 1)
  const last = Math.min(end - 1, now)
  const d = new Date(last)
  const midnight = (offset: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime()
  const priorEnd =
    last === end - 1 ? start : Math.min(start, new Date(d.getFullYear(), d.getMonth() - 1, d.getDate() + 1).getTime())
  const current = interval(span === 'week' ? midnight(-6) : start, midnight(1))
  const previous = span === 'week' ? interval(midnight(-13), current.from) : interval(monthStart(month, -1), priorEnd)
  const equipment = new Map(stations(diary).map((s) => [s.id, s]))
  const history = diary.sessions.filter((s) => s.endedAt && s.endedAt <= now && s.startedAt <= last && s.sets.length)
  for (const session of history) {
    const period = [current, previous].find((p) => session.startedAt >= p.from && session.startedAt < p.until)
    if (!period) continue
    period.sessions++
    for (const set of session.sets) {
      if (set.warmup) continue
      const station = equipment.get(set.stationId)
      if (!station) continue
      period.sets++
      period.tonnage += load(station, set.kg, set.bodyKg) * set.reps
    }
  }
  current.tonnage = roundedKg(current.tonnage)
  previous.tonnage = roundedKg(previous.tonnage)
  const milestones = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2000, 5000, 10000, 20000]
  return {
    current,
    previous,
    ...streaks(history, last),
    total: history.length,
    earned: milestones.findLast((n) => history.length >= n),
    next: milestones.find((n) => history.length < n),
  }
}
