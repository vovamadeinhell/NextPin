import type { Diary, Goal, Program, Session, Station, WorkoutSet } from './model.ts'

// A set entered after midnight still belongs to the day its workout started.
export function previousWorkEntry(diary: Diary, stationId: string, before = Infinity, gymId = diary.gym?.id ?? 'home') {
  let result: { set: WorkoutSet; startedAt: number } | undefined
  for (let i = diary.sessions.length - 1; i >= 0; i--) {
    const session = diary.sessions[i]
    if (
      !session.endedAt ||
      (session.gymId ?? 'home') !== gymId ||
      session.endedAt > before ||
      session.startedAt >= before ||
      (result && session.endedAt <= result.set.at)
    )
      continue
    const prior = session.sets.findLast((s) => s.stationId === stationId && !s.warmup)
    if (prior && (!result || prior.at > result.set.at)) result = { set: prior, startedAt: session.startedAt }
  }
  return result
}

export function previousWorkSet(diary: Diary, stationId: string, before?: number, gymId?: string) {
  return previousWorkEntry(diary, stationId, before, gymId)?.set
}

export function nextExercise(session: Session, current: Station, equipment: Station[]) {
  const latest = session.sets.at(-1)
  const index = session.stationIds.indexOf(current.id)
  if (index < 0 || !latest || latest.warmup || latest.stationId !== current.id) return
  const counts = new Map<string, number>()
  const stopped = new Set<string>()
  for (const set of session.sets) {
    if (set.effort === 'pain') stopped.add(set.stationId)
    if (!set.warmup) counts.set(set.stationId, (counts.get(set.stationId) ?? 0) + 1)
  }
  if (stopped.has(current.id) || (counts.get(current.id) ?? 0) < goalFor(session, current).sets) return
  for (let i = 1; i < session.stationIds.length; i++) {
    const id = session.stationIds[(index + i) % session.stationIds.length]
    const candidate = equipment.find((s) => s.id === id)
    if (candidate && !stopped.has(id) && (counts.get(id) ?? 0) < goalFor(session, candidate).sets) return candidate
  }
}

export function goalFor(session: Session | undefined, station: Station): Goal {
  return session?.goals?.[station.id] ?? { sets: 3, minReps: 8, maxReps: 12, rest: station.rest }
}

export function repRange({ minReps, maxReps }: Goal): string {
  return minReps === maxReps ? String(minReps) : minReps + '–' + maxReps
}

export function lastWorkout(diary: Diary) {
  return diary.sessions.findLast((session) => session.endedAt && session.sets.length > 0)
}

// Follow the final plan including replacements. Never copy logged sets into a new workout.
export function repeatProgram(session: Session, equipment: Station[]): Program {
  const byId = new Map(equipment.map((s) => [s.id, s]))
  return {
    id: session.id,
    name: session.name,
    exercises: session.stationIds.map((stationId) => {
      const station = byId.get(stationId)
      if (!station) throw new Error('Упражнение больше недоступно в зале.')
      return { stationId, ...goalFor(session, station) }
    }),
  }
}

export function programSession(program: Program, id: string, at: number): Session {
  const goals = Object.fromEntries(program.exercises.map(({ stationId, ...goal }) => [stationId, goal]))
  return {
    id,
    name: program.name,
    startedAt: at,
    sets: [],
    stationIds: program.exercises.map((x) => x.stationId),
    goals,
  }
}
