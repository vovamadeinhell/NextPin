import type { Diary, Session, Station, WorkoutSet } from '../model.ts'
import { stations } from '../state.ts'
import { load } from './equipment.ts'
import { affectsAdvice } from './progression.ts'
import { forSet } from './stack.ts'
import { trainingAdvice } from './trainingTrend.ts'

function result(station: Station, set: WorkoutSet) {
  return { kg: set.kg, reps: set.reps, loadKg: load(station, set.kg, set.bodyKg), at: set.at }
}

// A change of station (even mid-session) starts a separate comparison.
export function reviewExercises(diary: Diary, session: Session) {
  if (!session.endedAt || !session.sets.length) return []
  const equipment = new Map(stations(diary).map((station) => [station.id, station]))
  const groups = new Map<string, WorkoutSet[]>()
  for (const set of session.sets) {
    if (!affectsAdvice(set)) continue
    const group = groups.get(set.stationId) ?? []
    group.push(set)
    groups.set(set.stationId, group)
  }
  const prior = new Map<string, { set: WorkoutSet; session: Session }>()
  for (const past of diary.sessions) {
    if ((past.gymId ?? 'home') !== (session.gymId ?? 'home')) continue
    if (!past.endedAt || past.startedAt >= session.startedAt || past.endedAt > session.startedAt) continue
    for (const set of past.sets) {
      if (!set.warmup && groups.has(set.stationId) && (prior.get(set.stationId)?.set.at ?? 0) <= set.at) {
        prior.set(set.stationId, { set, session: past })
      }
    }
  }
  return [...groups].flatMap(([id, sets]) => {
    const last = sets.findLast((set) => !set.warmup)
    if (!last) return []
    const station = forSet(equipment.get(id)!, last)
    const previous = prior.get(id)
    const discomfort = sets.some((set) => set.effort === 'pain')
    const advice = trainingAdvice(diary, session, station, last.bodyKg)
    return {
      station,
      last: result(station, last),
      previous:
        previous && JSON.stringify(previous.set.stackProfile) === JSON.stringify(last.stackProfile)
          ? { ...result(station, previous.set), startedAt: previous.session.startedAt, sessionId: previous.session.id }
          : undefined,
      next: discomfort ? undefined : { kg: advice.nextKg, reps: advice.nextReps },
      reason: advice.reason,
    }
  })
}

export function workingTotals(sets: WorkoutSet[], equipment: ReadonlyMap<string, Station>) {
  let tonnage = 0
  let count = 0
  let reps = 0
  for (const set of sets) {
    if (set.warmup) continue
    tonnage += load(equipment.get(set.stationId)!, set.kg, set.bodyKg) * set.reps
    reps += set.reps
    count++
  }
  return { tonnage, sets: count, reps }
}

// Use the closest completed workout by time, even after a backup with unsorted sessions.
export function compareWorkouts(diary: Diary, session: Session) {
  if (!session.endedAt || !session.sets.some((set) => !set.warmup)) return
  let prior: Session | undefined
  for (const past of diary.sessions) {
    if ((past.gymId ?? 'home') !== (session.gymId ?? 'home')) continue
    if (!past.endedAt || past.endedAt > session.startedAt || past.startedAt >= session.startedAt) continue
    if ((!prior || past.endedAt > prior.endedAt!) && past.sets.some((set) => !set.warmup)) prior = past
  }
  if (!prior) return
  const equipment = new Map(stations(diary).map((station) => [station.id, station]))
  function totals(entry: Session) {
    const { tonnage, sets } = workingTotals(entry.sets, equipment)
    return { tonnage, sets, seconds: Math.round((entry.endedAt! - entry.startedAt) / 1000) }
  }
  return { previous: totals(prior), current: totals(session), at: prior.startedAt, name: prior.name }
}
