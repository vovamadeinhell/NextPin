import type { Muscle, Session, Station, WorkoutSet } from '../model.ts'
import { load } from './equipment.ts'
import { contribution } from './muscleVolume.ts'
import { e1rm } from './progression.ts'

export function monthStart(at: number, offset = 0) {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth() + offset, 1).getTime()
}

export function visitCalendar(sessions: Session[], month: number) {
  const first = new Date(monthStart(month))
  const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  const days = Array.from({ length: count }, (_, i) => ({
    at: new Date(first.getFullYear(), first.getMonth(), i + 1).getTime(),
    visits: 0,
  }))
  for (const session of sessions) {
    if (session.endedAt && session.sets.length && monthStart(session.startedAt) === first.getTime()) {
      days[new Date(session.startedAt).getDate() - 1].visits++
    }
  }
  return { offset: (first.getDay() + 6) % 7, days }
}

export function countsForStrength(set: WorkoutSet) {
  return !set.warmup && set.effort !== 'pain'
}

type Best = { at: number; value: number; loadKg: number; reps: number }
type Visit = { weight: Best; rm: Best }

// Keep a real set for each record. The heaviest set need not have the highest e1RM.
function addBest(existing: Visit | undefined, { weight, rm }: Visit): Visit {
  if (!existing) return { weight, rm }
  return {
    weight:
      weight.value > existing.weight.value ||
      (weight.value === existing.weight.value && weight.reps > existing.weight.reps)
        ? weight
        : existing.weight,
    rm: rm.value > existing.rm.value + 1e-8 ? rm : existing.rm,
  }
}

function dayNumber(at: number) {
  const d = new Date(at)
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000
}

// Use distinct local dates so splitting one visit into several workouts can't trigger a plateau.
function checkPlateau(points: Visit[], lastPainDay: number) {
  const days = new Map<number, Best>()
  for (const { rm } of points) {
    const day = dayNumber(rm.at)
    if (day > lastPainDay && rm.value > (days.get(day)?.value ?? 0)) days.set(day, rm)
  }
  const recent = [...days.values()].slice(-4)
  const first = recent[0]
  const last = recent.at(-1)
  const span = last ? dayNumber(last.at) - dayNumber(first.at) : 0
  if (!last || recent.length < 4 || span < 14 || span > 42) {
    return { status: 'insufficient' as const, first, last, count: recent.length, span }
  }
  const values = recent.map(({ value }) => value)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const flat = max <= min * 1.02 + 1e-8 && last.value <= first.value + 1e-8
  return { status: flat ? ('plateau' as const) : ('changing' as const), first, last, min, max }
}

export function exerciseStats(sessions: Session[], station: Station) {
  const points: Visit[] = []
  let records: Visit | undefined
  let lastPainDay = -Infinity
  for (const session of sessions) {
    if (!session.endedAt) continue
    let visit: Visit | undefined
    for (const set of session.sets) {
      if (set.stationId !== station.id) continue
      if (set.effort === 'pain') lastPainDay = Math.max(lastPainDay, dayNumber(session.startedAt))
      if (!countsForStrength(set)) continue
      const loadKg = load(station, set.kg, set.bodyKg)
      const best = { at: session.startedAt, loadKg, reps: set.reps }
      visit = addBest(visit, {
        weight: { ...best, value: loadKg },
        rm: { ...best, value: e1rm(loadKg, set.reps) },
      })
    }
    if (visit) points.push(visit)
  }
  points.sort((a, b) => a.rm.at - b.rm.at)
  for (const visit of points) {
    records = addBest(records, visit)
  }
  const previous = points.at(-2)
  const latest = points.at(-1)
  const delta = latest &&
    previous && {
      weight: Math.round((latest.weight.value - previous.weight.value) * 100) / 100,
      rm: Math.round((latest.rm.value - previous.rm.value) * 100) / 100,
    }
  return { points, records, previous, latest, delta, plateau: checkPlateau(points, lastPainDay) }
}

export function weeklyMuscleLoad(sessions: Session[], equipment: Map<string, Station>, now: number) {
  const today = new Date(now)
  const weekday = (today.getDay() + 6) % 7
  const monday = dayNumber(now) - weekday
  const weeks = Array.from({ length: 6 }, (_, index) => {
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() + (index - 5) * 7 - weekday)
    return { at: start.getTime(), sets: new Map<Muscle, number>() }
  })
  for (const session of sessions) {
    if (!session.endedAt) continue
    for (const set of session.sets) {
      if (set.warmup || set.at < weeks[0].at || set.at > now) continue
      const station = equipment.get(set.stationId)
      if (!station) continue
      const week = weeks[5 + Math.floor((dayNumber(set.at) - monday) / 7)]
      for (const muscle of [station.primary, ...station.secondary]) {
        week.sets.set(muscle, (week.sets.get(muscle) ?? 0) + contribution(station, muscle))
      }
    }
  }
  return weeks
}
