import type { CoachProfile, Diary, Goal, Muscle, Program, Station } from '../model.ts'
import { currentGym, stations } from '../state.ts'
import { muscleNames } from './catalog.ts'
import { load, weights } from './equipment.ts'
import { contribution } from './muscleVolume.ts'
import { roundedKg } from './stack.ts'

export const defaultCoach: CoachProfile = { goal: 'fitness', days: 3, minutes: 45, avoid: [] }

const goals: Record<CoachProfile['goal'], Goal> = {
  strength: { sets: 3, minReps: 5, maxReps: 8, rest: 150 },
  growth: { sets: 3, minReps: 8, maxReps: 12, rest: 105 },
  fitness: { sets: 2, minReps: 10, maxReps: 15, rest: 75 },
}

const templates: Record<string, Muscle[]> = {
  'Всё тело': ['quads', 'chest', 'lats', 'hamstrings', 'upperBack', 'glutes', 'sideDelt', 'core'],
  'Всё тело Б': ['glutes', 'upperBack', 'frontDelt', 'quads', 'chest', 'lats', 'calves', 'core'],
  'Верх тела': ['chest', 'lats', 'frontDelt', 'upperBack', 'triceps', 'biceps', 'sideDelt', 'rearDelt'],
  'Низ тела': ['quads', 'hamstrings', 'glutes', 'calves', 'core', 'adductors'],
  'Верх тела Б': ['upperBack', 'chest', 'lats', 'sideDelt', 'biceps', 'triceps', 'rearDelt', 'frontDelt'],
  'Низ тела Б': ['glutes', 'quads', 'hamstrings', 'core', 'adductors', 'calves'],
}
const plans = {
  1: ['Всё тело'],
  2: ['Всё тело', 'Всё тело Б'],
  3: ['Всё тело', 'Верх тела', 'Низ тела'],
  4: ['Верх тела', 'Низ тела', 'Верх тела Б', 'Низ тела Б'],
}
const muscles = Object.keys(muscleNames) as Muscle[]
const weekMs = 7 * 86_400_000

// Preserve a stop until a later completed session contains pain-free work.
// Copies of the same station share that stop, but not their weight settings.
function candidates(diary: Diary, profile: CoachProfile, now: number) {
  const equipment = stations(diary)
  const byId = new Map(equipment.map((s) => [s.id, s]))
  const omit = new Set([...diary.hidden, ...profile.avoid])
  const stops = new Map<string, number>()
  const resumed = new Map<string, number>()
  const familiar = new Set<string>()
  const gymId = currentGym(diary).id
  for (const session of diary.sessions) {
    if (session.startedAt > now || (session.gymId ?? 'home') !== gymId) continue
    for (const set of session.sets) {
      if (set.at > now) continue
      const key = byId.get(set.stationId)?.templateId ?? set.stationId
      if (set.effort === 'pain') stops.set(key, Math.max(stops.get(key) ?? 0, set.at))
      else if (!set.warmup && session.endedAt && session.endedAt <= now) {
        resumed.set(key, Math.max(resumed.get(key) ?? 0, session.startedAt))
        if (session.endedAt > now - 6 * weekMs) familiar.add(set.stationId)
      }
    }
  }
  const body = diary.measurements.findLast((entry) => entry.at <= now)?.bodyKg ?? 0
  const available = equipment.filter((station) => {
    const key = station.templateId ?? station.id
    if (omit.has(station.id) || (stops.get(key) ?? -1) >= (resumed.get(key) ?? 0)) return false
    return weights(station, body).length > 0
  })
  return { available, familiar }
}

export function coachPlan(diary: Diary, profile: CoachProfile, now: number): Program[] {
  const { available, familiar } = candidates(diary, profile, now)
  if (!available.length) return []
  const goal = goals[profile.goal]
  const used = new Set<string>()
  const favorites = new Set(diary.favorites)
  const score = (s: Station) =>
    Number(favorites.has(s.id)) * 8 +
    Number(familiar.has(s.id)) * 4 +
    Number(!!s.templateId) * 2 +
    Number(s.secondary.length > 0) -
    Number(used.has(s.id)) * 2

  return plans[profile.days].map((name, index) => {
    const priority = templates[name]
    const focus =
      profile.focus && (name.startsWith('Всё тело') || priority.includes(profile.focus)) ? [profile.focus] : []
    const order = new Set([...focus, ...priority])
    // Small gyms may only have equipment for the other half of a split.
    const fallback = !available.some((s) => order.has(s.primary))
    if (fallback || name.startsWith('Всё тело')) for (const muscle of muscles) order.add(muscle)
    const exercises: Program['exercises'] = []
    const movements = new Set<string>()
    let remaining = (profile.minutes - 5) * 60
    for (const target of order) {
      if (exercises.length >= (profile.minutes === 30 ? 5 : 8)) break
      const station = available
        .filter((s) => s.primary === target && !movements.has(s.movement))
        .sort((a, b) => score(b) - score(a))[0]
      if (!station) continue
      const rest = Math.max(goal.rest, station.rest)
      // Allow a minute to change stations, 45 seconds per set and rests between sets.
      const seconds = 60 + goal.sets * 45 + (goal.sets - 1) * rest
      if (seconds > remaining) continue
      remaining -= seconds
      used.add(station.id)
      movements.add(station.movement)
      exercises.push({ stationId: station.id, ...goal, rest })
    }
    const day = index + 1
    return { id: 'coach-day-' + day, name: 'День ' + day + ' · ' + (fallback ? 'Мой зал' : name), exercises }
  })
}

export type Week = {
  sessions: number
  sets: number
  tonnage: number
  muscles: Record<Muscle, number>
  sessionIds: string[]
}

function emptyWeek(): Week {
  return {
    sessions: 0,
    sets: 0,
    tonnage: 0,
    muscles: Object.fromEntries(muscles.map((m) => [m, 0])) as Record<Muscle, number>,
    sessionIds: [],
  }
}

// Attribute the whole visit to its completion time, even across the boundary.
export function weeklyReport(diary: Diary, now: number) {
  const equipment = new Map(stations(diary).map((s) => [s.id, s]))
  const current = emptyWeek()
  const previous = emptyWeek()
  const sessions = diary.sessions
    .filter((s) => s.endedAt && s.endedAt <= now && s.endedAt > now - 2 * weekMs)
    .sort((a, b) => b.endedAt! - a.endedAt!)
  for (const session of sessions) {
    const week = session.endedAt! > now - weekMs ? current : previous
    const before = week.sets
    for (const set of session.sets) {
      if (set.warmup) continue
      const station = equipment.get(set.stationId)
      if (!station) continue
      week.sets++
      week.tonnage += load(station, set.kg, set.bodyKg) * set.reps
      for (const muscle of [station.primary, ...station.secondary])
        week.muscles[muscle] += contribution(station, muscle)
    }
    if (week.sets > before) {
      week.sessions++
      week.sessionIds.push(session.id)
    }
  }
  current.tonnage = roundedKg(current.tonnage)
  previous.tonnage = roundedKg(previous.tonnage)
  const volume = current.muscles
  const peak = Math.max(...Object.values(volume))
  const low = Math.min(...Object.values(volume))
  const most = peak === low ? [] : muscles.filter((m) => volume[m] === peak).slice(0, 3)
  const least = peak === low ? [] : muscles.filter((m) => volume[m] === low).slice(0, 3)
  const summary = !current.sets
    ? 'За последние 7 дней нет завершённых тренировок с рабочими подходами.'
    : !previous.sets
      ? 'За предыдущие 7 дней нет рабочих подходов для сравнения.'
      : `За 7 дней число рабочих подходов ${current.sets === previous.sets ? 'не изменилось' : current.sets > previous.sets ? 'выросло' : 'снизилось'} · ${previous.sets} → ${current.sets}. Тоннаж · ${previous.tonnage.toLocaleString('ru-RU')} → ${current.tonnage.toLocaleString('ru-RU')} кг.`
  const note =
    'За рабочий подход основная группа получает 1, вспомогательная — 0,5. По объёму нельзя судить о силе мышц.'
  return { current, previous, most, least, summary, note }
}
