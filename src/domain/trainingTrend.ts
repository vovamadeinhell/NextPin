import type { Diary, Goal, Session, Station, WorkoutSet } from '../model.ts'
import { goalFor } from '../programs.ts'
import { load, resistanceScale } from './equipment.ts'
import { advise, affectsAdvice } from './progression.ts'
import { exerciseStations } from './stack.ts'
import { exerciseStats } from './statistics.ts'

type Advice = ReturnType<typeof advise>
const day = 86_400_000

function samePrescription(a: Goal, b: Goal) {
  return a.sets === b.sets && a.minReps === b.minReps && a.maxReps === b.maxReps
}

function stationSets(visit: Session, station: Station) {
  return visit.sets.filter((set) => set.stationId === station.id && affectsAdvice(set))
}

function comparable(visit: Session, station: Station, goal: Goal, sets: WorkoutSet[]) {
  return (
    !visit.deload &&
    samePrescription(goalFor(visit, station), goal) &&
    sets.every(
      (set) => set.effort !== 'pain' && JSON.stringify(set.stackProfile) === JSON.stringify(station.stackProfile),
    )
  )
}

// Visits are newest first. A different stack, goal, discomfort or a lighter
// week starts a new series, even when old and new weights happen to match.
function trend(visits: Session[], station: Station, goal: Goal) {
  const days = new Set<string>()
  const series: Session[] = []
  const finalSets: WorkoutSet[] = []
  for (const visit of visits) {
    const sets = stationSets(visit, station)
    if (!comparable(visit, station, goal, sets)) break
    const date = new Date(visit.startedAt).toDateString()
    if (!days.has(date)) {
      if (days.size === 4) break
      days.add(date)
      finalSets.push(sets.at(-1)!)
    }
    series.push(visit)
  }
  const [last, previous] = finalSets
  const repeatedFailure =
    last?.effort === 'failure' &&
    previous?.effort === 'failure' &&
    last.at - previous.at <= 21 * day &&
    Math.abs(load(station, last.kg, last.bodyKg) - load(station, previous.kg, previous.bodyKg)) < 1e-8
  const plateau = days.size === 4 && exerciseStats(series, station).plateau.status === 'plateau'
  return { repeatedFailure, plateau }
}

export function deloadSuggestion(diary: Diary, now: number): string | undefined {
  if ((diary.deloadUntil ?? 0) > now) return
  const gym = diary.gym?.id ?? 'home'
  const since = Math.max(now - 57 * day, diary.deloadUntil ?? 0)
  const history = new Map<string, Session[]>()
  for (const session of diary.sessions) {
    if (!session.endedAt || session.endedAt > now || session.startedAt < since || (session.gymId ?? 'home') !== gym)
      continue
    for (const id of new Set(session.sets.filter(affectsAdvice).map((set) => set.stationId))) {
      const group = history.get(id) ?? []
      group.push(session)
      history.set(id, group)
    }
  }
  let flat: string | undefined
  for (const station of exerciseStations(diary)) {
    const visits = history.get(station.id)
    if (!visits || visits.length < 2 || diary.hidden.includes(station.id)) continue
    visits.sort(newestFirst)
    if (visits[0].endedAt! < now - 14 * day) continue
    const { repeatedFailure, plateau } = trend(visits, station, goalFor(visits[0], station))
    if (repeatedFailure)
      return station.name + '. Два занятия подряд последний подход был до отказа при той же нагрузке.'
    if (plateau)
      flat ??= station.name + '. Возможен застой. За четыре тренировочных дня расчётная сила почти не изменилась.'
  }
  return flat
}

function newestFirst(a: Session, b: Session) {
  return b.endedAt! - a.endedAt!
}

// A light week must not permanently replace a proven working weight. Only
// return a single step when the lighter sessions were completed comfortably.
function resumeWeight(visits: Session[], station: Station, goal: Goal, body: number, at: number) {
  const index = visits.findIndex((visit) => !visit.deload)
  if (index <= 0 || at - visits[index].endedAt! > 42 * day) return
  const scale = resistanceScale(station, body)
  let last = -1
  for (let i = 0; i <= index; i++) {
    const visit = visits[i]
    const sets = stationSets(visit, station)
    if (
      !samePrescription(goalFor(visit, station), goal) ||
      sets.length < goal.sets ||
      sets.some(
        (set) =>
          set.effort === 'pain' ||
          set.effort === 'failure' ||
          set.reps < goal.minReps ||
          set.manualWeight ||
          JSON.stringify(set.stackProfile) !== JSON.stringify(station.stackProfile) ||
          (station.equipmentType.startsWith('bodyweight') && set.bodyKg !== body),
      )
    )
      return
    const level = scale.indexOf(sets.at(-1)!.kg)
    if (level < 0) return
    if (i === 0) last = level
    if (i === index && level > last) return scale[last + 1]
  }
}

// 'kg' is the next set in this session. 'nextKg' is the next session.
// Move down the resistance scale, not the numeric labels (counterweights).
function lighter(
  advice: Advice,
  station: Station,
  body: number,
  goal: Goal,
  anchor: number,
  lower: boolean,
  why: string,
) {
  const scale = resistanceScale(station, body)
  const index = scale.indexOf(anchor)
  const target = index < 0 ? advice.kg : lower && index > 0 ? scale[index - 1] : anchor
  const kg = load(station, target, body) < load(station, advice.kg, body) ? target : advice.kg
  const reason =
    index < 0
      ? 'Вес задан вручную. Сверьте более лёгкую отметку на тренажёре.'
      : load(station, kg, body) < load(station, anchor, body)
        ? 'Снизьте нагрузку и оставьте запас повторов.'
        : 'Сохраните нагрузку и оставьте запас повторов.'
  return { kg, reps: goal.minReps, nextKg: kg, nextReps: goal.minReps, reason: why + ' ' + reason }
}

/** The same rule powers the first set, mid-session guidance and historical review. */
export function trainingAdvice(diary: Diary, session: Session | undefined, station: Station, body: number): Advice {
  const gym = session ? (session.gymId ?? 'home') : (diary.gym?.id ?? 'home')
  const at = session?.startedAt ?? Date.now()
  const deload = session ? session.deload : (diary.deloadUntil ?? 0) > at
  const goal = goalFor(session, station)
  const current = session && stationSets(session, station).length ? session : undefined
  const past = diary.sessions
    .filter(
      (visit) =>
        visit.endedAt &&
        visit.startedAt < at &&
        visit.endedAt <= at &&
        (visit.gymId ?? 'home') === gym &&
        visit.sets.some((set) => set.stationId === station.id && affectsAdvice(set)),
    )
    .sort(newestFirst)
  const recent = current ?? past[0]
  const sets = recent ? stationSets(recent, station) : []
  const last = sets.at(-1)
  const advice = advise(station, sets, body, goal)
  if (!last && !deload) return advice
  if (station.equipmentType.startsWith('bodyweight') && !resistanceScale(station, body).length) return advice
  if (sets.some((set) => set.effort === 'pain')) {
    if (current) return advice
    return { ...advice, reason: 'В прошлой тренировке был дискомфорт. Проверьте нагрузку перед рабочим подходом.' }
  }
  if (deload) {
    // Lower once at the beginning of the week, never once per set or per workout.
    const sameScale = JSON.stringify(last?.stackProfile) === JSON.stringify(station.stackProfile)
    const anchor =
      last && sameScale && (!station.equipmentType.startsWith('bodyweight') || last.bodyKg === body)
        ? last.kg
        : advice.kg
    return lighter(advice, station, body, goal, anchor, !recent?.deload, 'Облегчённая неделя.')
  }
  if (!current && !samePrescription(goalFor(recent, station), goal)) {
    return {
      ...advice,
      nextKg: advice.kg,
      nextReps: advice.reps,
      reason: 'Цель изменилась. Проверьте вес в первом подходе.',
    }
  }

  const visits = current ? [current, ...past] : past
  if (!current && recent.deload) {
    const kg = resumeWeight(visits, station, goal, body, at)
    if (kg !== undefined) {
      return {
        kg,
        reps: goal.minReps,
        nextKg: kg,
        nextReps: goal.minReps,
        reason: 'Облегчённая неделя завершена. Вернитесь к рабочей нагрузке на один шаг с запасом повторов.',
      }
    }
    if (load(station, advice.nextKg, body) > load(station, advice.kg, body))
      return {
        ...advice,
        nextKg: advice.kg,
        nextReps: advice.reps,
        reason: 'После облегчённой недели проверьте нагрузку без повышения веса.',
      }
  }
  const { repeatedFailure, plateau } = trend(visits, station, goal)
  if (repeatedFailure && last) {
    const result = lighter(
      advice,
      station,
      body,
      goal,
      last.kg,
      true,
      'Два занятия подряд последний подход был до отказа.',
    )
    if (current) return { ...advice, nextKg: result.nextKg, nextReps: result.nextReps, reason: result.reason }
    return result
  }
  if (
    !current &&
    last &&
    advice.kg === last.kg &&
    load(station, advice.nextKg, body) > load(station, last.kg, body) + 1e-8
  )
    advice.reason = `В прошлый раз выполнена цель ${goal.sets} × ${goal.maxReps}. Стартовая нагрузка уже повышена на один шаг.`
  if (plateau)
    advice.reason = 'Возможен застой. На четырёх тренировках расчётная сила почти не менялась. ' + advice.reason
  if (current) return advice
  return { ...advice, kg: advice.nextKg, reps: advice.nextReps }
}
