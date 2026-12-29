import { z } from 'zod'
import {
  aiModelSchema,
  coachSchema,
  gymSchema,
  monthKey,
  photoSchema,
  diarySchema,
  id,
  time,
  setSchema,
  sessionSchema,
  measurementSchema,
  setupSchema,
  stationSchema,
  programSchema,
  stackProfileSchema,
} from './model.ts'
import type { Diary, Session, Station, WorkoutSet, Measurement } from './model.ts'
import { validEquipment, weights } from './domain/index.ts'
import { exerciseStations, forSet, manualAllowed, supportsStack } from './domain/stack.ts'
import { goalFor, lastWorkout, programSession, repeatProgram } from './programs.ts'

export const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('start'), session: sessionSchema }),
  z.object({ type: z.literal('saveProgram'), program: programSchema }),
  z.object({ type: z.literal('coach'), profile: coachSchema }),
  z.object({ type: z.literal('savePlan'), programs: z.array(programSchema).min(1).max(4), profile: coachSchema }),
  z.object({ type: z.literal('deload'), until: time.or(z.literal(0)) }),
  z.object({ type: z.literal('monthGoal'), month: monthKey, value: z.number().int().min(0).max(100) }),
  z.object({ type: z.literal('weeklyReport'), value: z.boolean() }),
  z.object({ type: z.literal('createGym'), gym: gymSchema }),
  z.object({ type: z.literal('switchGym'), gymId: id }),
  z.object({ type: z.literal('renameGym'), name: gymSchema.shape.name }),
  z.object({ type: z.literal('favorite'), stationId: id, value: z.boolean() }),
  z.object({ type: z.literal('photo'), stationId: id, gymId: id, value: photoSchema.nullable() }),
  z.object({ type: z.literal('deleteProgram'), programId: id }),
  z.object({ type: z.literal('startProgram'), programId: id, sessionId: id, at: time }),
  z.object({ type: z.literal('repeatLast'), sessionId: id, at: time }),
  z.object({ type: z.literal('finish'), sessionId: id, at: time }),
  z.object({ type: z.literal('discardEmpty'), sessionId: id, endedAt: time.optional() }),
  z.object({ type: z.literal('deleteSession'), sessionId: id, endedAt: time }),
  z.object({ type: z.literal('add'), sessionId: id, stationId: id }),
  z.object({ type: z.literal('removeExercise'), sessionId: id, stationId: id }),
  z.object({ type: z.literal('swap'), sessionId: id, from: id, to: id }),
  z.object({
    type: z.literal('log'),
    sessionId: id,
    set: setSchema,
    setup: setupSchema.optional(),
    replace: id.optional(),
  }),
  z.object({ type: z.literal('remove'), sessionId: id, setId: id }),
  z.object({
    type: z.literal('editSet'),
    sessionId: id,
    setId: id,
    kg: setSchema.shape.kg,
    reps: setSchema.shape.reps,
    effort: setSchema.shape.effort,
    warmup: setSchema.shape.warmup,
    manualWeight: setSchema.shape.manualWeight,
  }),
  z.object({ type: z.literal('stackProfile'), stationId: id, profile: stackProfileSchema.nullable() }),
  z.object({ type: z.literal('restNotifications'), value: z.boolean() }),
  z.object({ type: z.literal('adjustRest'), sessionId: id, setId: id, until: time.or(z.literal(0)) }),
  z.object({ type: z.literal('restore'), sessionId: id, set: setSchema }),
  z.object({ type: z.literal('setup'), stationId: id, setup: setupSchema }),
  z.object({ type: z.literal('measure'), value: measurementSchema }),
  z.object({ type: z.literal('hide'), stationId: id, hidden: z.boolean() }),
  z.object({ type: z.literal('custom'), station: stationSchema }),
  z.object({ type: z.literal('consent'), value: z.boolean() }),
  z.object({ type: z.literal('aiModel'), value: aiModelSchema }),
  z.object({ type: z.literal('import'), diary: diarySchema }),
])
export type Action = z.infer<typeof actionSchema>
export const emptyDiary = (): Diary => ({
  sessions: [],
  measurements: [],
  setups: {},
  custom: [],
  hidden: [],
  aiConsent: false,
})
export const bodyKg = (d: Diary) => d.measurements.at(-1)?.bodyKg ?? 0
export const active = (d: Diary) => d.sessions.find((s) => !s.endedAt)
export function canRemoveExercise(session: Session, stationId: string) {
  return (
    !session.endedAt &&
    session.stationIds.length > 1 &&
    session.stationIds.includes(stationId) &&
    !session.sets.some((set) => set.stationId === stationId)
  )
}
export function stoppedForPain(session: Session | undefined, stationId: string, at = Infinity): boolean {
  return session?.sets.some((set) => set.stationId === stationId && set.effort === 'pain' && set.at <= at) ?? false
}
export class ExerciseStoppedError extends Error {
  constructor() {
    super('Вы отметили дискомфорт. Выберите другое упражнение.')
  }
}
export const stations = exerciseStations
export const currentGym = (d: Diary) => d.gym ?? { id: 'home', name: 'Основной зал' }
export const allGyms = (d: Diary) => [currentGym(d), ...(d.otherGyms ?? []).map(({ id, name }) => ({ id, name }))]
function checkPhotos(d: Diary) {
  const size = [d, ...(d.otherGyms ?? [])].reduce(
    (n, g) => n + Object.values(g.photos ?? {}).reduce((s, p) => s + p.length, 0),
    0,
  )
  if (size > 1200000) throw new Error('Нет места для фото. Удалите один из старых снимков.')
}
export function restDeadline(d: Diary): number {
  const session = active(d)
  const last = session?.sets.at(-1)
  if (!session || !last || stoppedForPain(session, last.stationId) || !session.stationIds.includes(last.stationId))
    return 0
  const station = stations(d).find((s) => s.id === last.stationId)
  return station ? (session.restUntil ?? last.at + goalFor(session, station).rest * 1000) : 0
}
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Проверьте данные и доступную нагрузку.')
}
function validMeasurement(m: Measurement) {
  return m.muscleKg === undefined || m.muscleKg <= m.bodyKg * (1 - (m.fatPct ?? 0) / 100) + 1e-8
}
function validSet(d: Diary, station: Station, set: WorkoutSet) {
  check(!set.stackProfile || supportsStack(station))
  check(
    set.manualWeight
      ? manualAllowed(station, set.kg, set.bodyKg)
      : weights(forSet(station, set), set.bodyKg).includes(set.kg),
  )
  if (station.equipmentType.startsWith('bodyweight')) {
    check(d.measurements.some((m) => m.at <= set.at && m.bodyKg === set.bodyKg))
  }
}
function unusedId(d: Diary, key: string) {
  return !d.sessions.some((s) => s.id === key || s.sets.some((item) => item.id === key))
}

export function validateDiary(input: unknown): Diary {
  const d = diarySchema.parse(input)
  const equipment = stations(d)
  const byId = new Map(equipment.map((s) => [s.id, s]))
  check(byId.size === equipment.length && d.custom.every(validEquipment))
  const gyms = allGyms(d)
  check(new Set(gyms.map((g) => g.id)).size === gyms.length && gyms.some((g) => g.id === 'home'))
  check(new Set(gyms.map((g) => g.name.toLowerCase())).size === gyms.length)
  checkPhotos(d)
  check(d.coach?.avoid.every((key) => byId.has(key)) ?? true)
  for (const gym of [d, ...(d.otherGyms ?? [])]) {
    for (const key of Object.keys(gym.stackProfiles ?? {})) {
      const station = byId.get(key)
      check(station && supportsStack(station))
    }
    check(
      new Set(gym.hidden).size === gym.hidden.length && new Set(gym.favorites).size === (gym.favorites?.length ?? 0),
    )
    check(
      [...gym.hidden, ...Object.keys(gym.setups), ...(gym.favorites ?? []), ...Object.keys(gym.photos ?? {})].every(
        (key) => byId.has(key),
      ),
    )
  }
  const programs = d.programs ?? []
  check(new Set(programs.map((p) => p.id)).size === programs.length)
  check(programs.every((p) => p.exercises.every((x) => byId.has(x.stationId))))
  check(d.measurements.every((m, i) => (!i || m.at >= d.measurements[i - 1].at) && validMeasurement(m)))
  const seen = new Set<string>()
  d.sessions.forEach((s, i) => {
    check(gyms.some((g) => g.id === (s.gymId ?? 'home')) && (s.endedAt || (s.gymId ?? 'home') === currentGym(d).id))
    check(!seen.has(s.id) && (s.endedAt ? s.startedAt <= s.endedAt : i === d.sessions.length - 1))
    seen.add(s.id)
    check(Object.keys(s.goals ?? {}).every((key) => byId.has(key)))
    check(
      new Set(s.stationIds).size === s.stationIds.length &&
        s.stationIds.length &&
        s.stationIds.every((key) => byId.has(key) && (s.endedAt || !d.hidden.includes(key))),
    )
    let lastAt = s.startedAt
    for (const set of s.sets) {
      const station = byId.get(set.stationId)
      check(station && !seen.has(set.id) && set.at >= lastAt && (!s.endedAt || set.at <= s.endedAt))
      lastAt = set.at
      seen.add(set.id)
      validSet(d, station, set)
    }
  })
  return d
}

// A single reducer serves optimistic local writes, HTTP and the chat bot.
// Replacing a station changes the remaining plan, never the history of completed sets.
export function apply(d: Diary, input: Action): Diary {
  const action = actionSchema.parse(input)
  if (action.type === 'log' || action.type === 'restore') {
    // Undo can put back a set from before the stop. A new log cannot bypass it with an older timestamp.
    const cutoff = action.type === 'restore' ? action.set.at : Infinity
    if (stoppedForPain(active(d), action.set.stationId, cutoff)) throw new ExerciseStoppedError()
  }
  return reduce(d, action)
}

// Offline sets saved by an older version can already contain a second set after discomfort.
// Preserve that history for the conflict screen and JSON export only. Writes always go through apply.
export function recoverLocalCopy(base: Diary, actions: Action[]): Diary {
  return validateDiary(actions.reduce((d, action) => reduce(d, actionSchema.parse(action)), base))
}

function reduce(d: Diary, action: Action): Diary {
  const all = stations(d)
  function station(key: string, includeHidden = false) {
    const found = all.find((s) => s.id === key)
    check(found && (includeHidden || !d.hidden.includes(key)))
    return found
  }
  const current = active(d)
  const programs = d.programs ?? []
  function start(session: Session) {
    check(!current && !session.endedAt && unusedId(d, session.id) && d.sessions.length < 20000)
    session = { ...session }
    if (d.gym) session.gymId = d.gym.id
    else delete session.gymId
    if (d.deloadUntil && d.deloadUntil > session.startedAt) session.deload = true
    else delete session.deload
    return { ...d, sessions: [...d.sessions, session] }
  }
  function update(session: Session) {
    check(current && current.id === session.id && session.stationIds.length <= 120)
    return { ...d, sessions: [...d.sessions.slice(0, -1), session] }
  }
  function replace(from: string, to: string): Session {
    check(current && current.stationIds.includes(from) && !current.stationIds.includes(to))
    station(to)
    const goal = current.goals?.[from]
    return {
      ...current,
      ...(current.sets.at(-1)?.stationId === from && { restUntil: 0 }),
      stationIds: current.stationIds.map((key) => (key === from ? to : key)),
      ...(goal && { goals: { ...current.goals, [to]: { ...goal } } }),
    }
  }
  switch (action.type) {
    case 'weeklyReport':
      return { ...d, weeklyReport: action.value }
    case 'monthGoal': {
      const monthGoals = { ...d.monthGoals }
      if (action.value) monthGoals[action.month] = action.value
      else delete monthGoals[action.month]
      return { ...d, monthGoals }
    }
    case 'deload':
      return { ...d, deloadUntil: action.until || undefined }
    case 'savePlan':
    case 'coach': {
      action.profile.avoid.forEach((key) => station(key, true))
      if (action.type === 'coach') return { ...d, coach: action.profile }
      if (current) throw new Error('Завершите тренировку перед добавлением плана.')
      const combined = [...programs, ...action.programs]
      check(combined.length <= 100 && new Set(combined.map((p) => p.id)).size === combined.length)
      for (const p of action.programs)
        for (const item of p.exercises) {
          station(item.stationId)
          check(!action.profile.avoid.includes(item.stationId))
        }
      return { ...d, coach: action.profile, programs: combined }
    }
    case 'favorite': {
      station(action.stationId, true)
      const favorites = (d.favorites ?? []).filter((x) => x !== action.stationId)
      if (action.value) favorites.push(action.stationId)
      return { ...d, favorites }
    }
    case 'photo': {
      check(action.gymId === currentGym(d).id)
      station(action.stationId, true)
      const photos = { ...d.photos }
      if (action.value) photos[action.stationId] = action.value
      else delete photos[action.stationId]
      const result = { ...d, photos }
      checkPhotos(result)
      return result
    }
    case 'renameGym': {
      if (d.otherGyms?.some((g) => g.name.toLowerCase() === action.name.toLowerCase()))
        throw new Error('Зал с таким названием уже есть.')
      return { ...d, gym: { ...currentGym(d), name: action.name } }
    }
    case 'createGym':
    case 'switchGym': {
      if (current) throw new Error('Завершите тренировку, чтобы сменить зал.')
      const others = d.otherGyms ?? []
      if (action.type === 'createGym') {
        if (others.length >= 9) throw new Error('Можно сохранить до десяти залов.')
        if (allGyms(d).some((g) => g.id === action.gym.id || g.name.toLowerCase() === action.gym.name.toLowerCase()))
          throw new Error('Зал с таким названием уже есть.')
      }
      const target =
        action.type === 'createGym'
          ? { ...action.gym, hidden: d.custom.map((s) => s.id), setups: {} }
          : others.find((g) => g.id === action.gymId)
      check(target)
      const { id: key, name, ...settings } = target
      const { hidden, setups, stackProfiles, photos, favorites, ...rest } = d
      const previous = { ...currentGym(d), hidden, setups, stackProfiles, photos, favorites }
      return {
        ...rest,
        ...settings,
        gym: { id: key, name },
        otherGyms: [previous, ...others.filter((g) => g.id !== key)],
      }
    }
    case 'saveProgram': {
      const { program } = action
      program.exercises.forEach((x) => station(x.stationId, true))
      const exists = programs.some((p) => p.id === program.id)
      if (!exists && programs.length >= 100)
        throw new Error('Сохранено 100 программ. Удалите ненужную, чтобы добавить новую.')
      return {
        ...d,
        programs: exists ? programs.map((p) => (p.id === program.id ? program : p)) : [...programs, program],
      }
    }
    case 'deleteProgram': {
      check(programs.some((p) => p.id === action.programId))
      return { ...d, programs: programs.filter((p) => p.id !== action.programId) }
    }
    case 'repeatLast':
    case 'startProgram': {
      if (current) throw new Error('Сначала завершите текущую тренировку.')
      const last = lastWorkout(d)
      const program =
        action.type === 'startProgram'
          ? programs.find((p) => p.id === action.programId)
          : last && repeatProgram(last, all)
      if (!program) throw new Error('Программа недоступна. Обновите список.')
      if (program.exercises.some((x) => d.hidden.includes(x.stationId))) {
        throw new Error('В программе есть скрытые тренажёры. Верните их в разделе «Зал».')
      }
      program.exercises.forEach((x) => station(x.stationId))
      return start(programSession(program, action.sessionId, action.at))
    }
    case 'consent':
      return { ...d, aiConsent: action.value }
    case 'aiModel':
      return { ...d, aiModel: action.value }
    case 'restNotifications':
      return { ...d, restNotifications: action.value }
    case 'adjustRest': {
      const last = current?.sets.at(-1)
      check(current && current.id === action.sessionId && last && last.id === action.setId)
      check(action.until === 0 || (restDeadline(d) && action.until > last.at && action.until <= last.at + 3600000))
      return update({ ...current, restUntil: action.until })
    }
    case 'import': {
      const imported = validateDiary(action.diary)
      delete imported.restNotifications
      delete imported.weeklyReport
      return { ...imported, aiConsent: false }
    }
    case 'editSet': {
      const { sessionId, setId, kg, reps, effort, warmup } = action
      const session = d.sessions.find((item) => item.id === sessionId)
      const prior = session?.sets.find((s) => s.id === setId)
      check(session && prior)
      const revised = { ...prior, kg, reps, effort, warmup }
      if (action.manualWeight || (prior.manualWeight && kg === prior.kg)) revised.manualWeight = true
      else delete revised.manualWeight
      validSet(d, station(prior.stationId, true), revised)
      const updated = { ...session, sets: session.sets.map((s) => (s === prior ? revised : s)) }
      if (!session.endedAt && effort === 'pain' && session.sets.at(-1)?.stationId === prior.stationId)
        updated.restUntil = 0
      return { ...d, sessions: d.sessions.map((s) => (s === session ? updated : s)) }
    }
    case 'stackProfile': {
      check(supportsStack(station(action.stationId, true)))
      const stackProfiles = { ...d.stackProfiles }
      if (action.profile) stackProfiles[action.stationId] = action.profile
      else delete stackProfiles[action.stationId]
      return { ...d, stackProfiles }
    }
    case 'custom':
      check(!all.some((s) => s.id === action.station.id) && validEquipment(action.station) && d.custom.length < 200)
      return {
        ...d,
        custom: [...d.custom, action.station],
        ...(d.otherGyms && { otherGyms: d.otherGyms.map((g) => ({ ...g, hidden: [...g.hidden, action.station.id] })) }),
      }
    case 'measure': {
      const { value } = action
      check(d.measurements.length < 10000 && validMeasurement(value))
      return { ...d, measurements: [...d.measurements, value].sort((a, b) => a.at - b.at) }
    }
    case 'setup':
      station(action.stationId)
      return { ...d, setups: { ...d.setups, [action.stationId]: action.setup } }
    case 'hide': {
      station(action.stationId, true)
      const hidden = d.hidden.filter((h) => h !== action.stationId)
      if (action.hidden) {
        check(!current?.stationIds.includes(action.stationId))
        hidden.push(action.stationId)
      }
      return { ...d, hidden }
    }
    case 'start': {
      const s = action.session
      check(!s.sets.length && s.stationIds.length && new Set(s.stationIds).size === s.stationIds.length)
      s.stationIds.forEach((key) => station(key))
      Object.keys(s.goals ?? {}).forEach((key) => check(s.stationIds.includes(key)))
      return start(s)
    }
    case 'discardEmpty': {
      const session = d.sessions.find((s) => s.id === action.sessionId)
      // A cancellation cannot delete a completed entry, or vice versa.
      check(session && session.endedAt === action.endedAt && !session.sets.length)
      return { ...d, sessions: d.sessions.filter((s) => s !== session) }
    }
    case 'deleteSession': {
      const session = d.sessions.find((s) => s.id === action.sessionId)
      check(session && session.endedAt === action.endedAt && session.sets.length > 0)
      return { ...d, sessions: d.sessions.filter((s) => s !== session) }
    }
    case 'restore':
    case 'log': {
      const { sessionId } = action
      const restore = action.type === 'restore'
      const s = station(action.set.stationId, restore)
      // Only a restored entry carries its historical scale. New entries use the user's current scale.
      const set = { ...action.set }
      if (!restore) {
        if (s.stackProfile) set.stackProfile = s.stackProfile
        else delete set.stackProfile
      }
      validSet(d, s, set)
      check(set.id !== sessionId && unusedId(d, set.id))
      if (restore) check(current)
      else if (s.equipmentType.startsWith('bodyweight')) check(bodyKg(d) === set.bodyKg)
      const next =
        action.type === 'log' && action.replace
          ? replace(action.replace, s.id)
          : (current ?? {
              id: sessionId,
              startedAt: set.at,
              stationIds: [],
              sets: [],
              name: 'Свободная тренировка',
            })
      check(next.id === sessionId && next.sets.length < 1000 && set.at >= next.startedAt)
      const session: Session = {
        ...next,
        stationIds: restore ? next.stationIds : [...new Set([...next.stationIds, s.id])],
        sets: [...next.sets, set].sort((a, b) => a.at - b.at),
      }
      if (session.sets.at(-1) === set) {
        if (restore || set.effort === 'pain') session.restUntil = 0
        else delete session.restUntil
      }
      const result = current ? update(session) : start(session)
      if (action.type === 'log' && action.setup) result.setups = { ...d.setups, [s.id]: action.setup }
      return result
    }
    default:
      check(current && action.sessionId === current.id)
      switch (action.type) {
        case 'finish':
          check(action.at >= (current.sets.at(-1)?.at ?? current.startedAt))
          // Older clients may still replay a queued finish after removing the last set.
          if (!current.sets.length) return { ...d, sessions: d.sessions.slice(0, -1) }
          return update({ ...current, endedAt: action.at, restUntil: undefined })
        case 'remove':
          check(current.sets.some((x) => x.id === action.setId))
          return update({
            ...current,
            ...(current.sets.at(-1)?.id === action.setId && { restUntil: current.sets.length === 1 ? undefined : 0 }),
            sets: current.sets.filter((x) => x.id !== action.setId),
          })
        case 'add':
          station(action.stationId)
          check(!current.stationIds.includes(action.stationId))
          return update({ ...current, stationIds: [...current.stationIds, action.stationId] })
        case 'removeExercise': {
          const { stationId } = action
          check(canRemoveExercise(current, stationId))
          const stationIds = current.stationIds.filter((id) => id !== stationId)
          if (!current.goals?.[stationId]) return update({ ...current, stationIds })
          const goals = { ...current.goals }
          delete goals[stationId]
          return update({ ...current, stationIds, goals })
        }
        case 'swap':
          return update(replace(action.from, action.to))
      }
  }
}
