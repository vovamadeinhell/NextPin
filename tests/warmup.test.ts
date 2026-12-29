import { expect, it } from 'vitest'
import { workoutSummary } from '../src/anatomy/summary'
import { advise, catalog, load, muscleVolume, substitutes } from '../src/domain'
import { compareWorkouts, reviewExercises } from '../src/domain/review'
import type { Session, WorkoutSet } from '../src/model'
import { recommendation } from '../src/recommendation'
import { emptyDiary } from '../src/state'

const press = catalog.find((s) => s.id === 'chest-press')!
const db = catalog.find((s) => s.id === 'db-press')!

function set(at: number, kg: number, options: Partial<WorkoutSet> = {}): WorkoutSet {
  return { id: 's' + at, at, stationId: press.id, kg, bodyKg: 80, reps: 12, effort: 'work', ...options }
}

function workout(startedAt: number, sets: WorkoutSet[]): Session {
  return { id: 'w' + startedAt, name: 'Жим', startedAt, endedAt: startedAt + 9, stationIds: [press.id], sets }
}

it('отделяет разминочные подходы от рабочих в объёме, восстановлении и тоннаже', () => {
  const session = workout(10, [
    set(11, 20, { warmup: true }),
    set(12, 45),
    set(13, 55, { warmup: false, effort: 'pain' }),
  ])
  const diary = { ...emptyDiary(), sessions: [session] }
  const total = workoutSummary(diary, [session])
  expect(total).toMatchObject({ sets: 2, warmups: 1, tonnage: 1200 })
  expect(total.muscles.get('chest')).toBe(2)
  expect(total.muscles.get('triceps')).toBe(1)
  expect(muscleVolume(diary, 20).chest).toEqual({ sets: 2, freshness: 75 })
})

it('исключает разминку и дискомфорт из рекордов и исходной точки для следующих рекордов', () => {
  const baseline = workout(10, [set(11, 45)])
  const skipped = workout(20, [set(21, 90, { warmup: true }), set(22, 80, { effort: 'pain' })])
  const best = workout(30, [set(31, 50)])
  const diary = { ...emptyDiary(), sessions: [baseline, skipped, best] }
  expect(workoutSummary(diary, [skipped])).toMatchObject({ sets: 1, warmups: 1, tonnage: 960, records: 0 })
  expect(workoutSummary(diary, [best])).toMatchObject({ sets: 1, warmups: 0, records: 1 })
})

it('не засчитывает разминку в цель и сохраняет прогрессию через тренировку только с разминкой', () => {
  const goal = { sets: 2, minReps: 6, maxReps: 12, rest: 60 }
  const goals = { [press.id]: goal }
  const warmup = set(11, 60, { warmup: true })
  const work = set(12, 60)
  expect(advise(press, [warmup, work], 80, goal).nextKg).toBe(60)
  const last = { ...workout(10, [warmup, work, set(13, 60)]), goals }
  const skipped = workout(20, [set(21, 20, { warmup: true })])
  const current = { ...workout(30, [set(31, 25, { warmup: true, effort: 'failure' })]), endedAt: undefined, goals }
  const diary = { ...emptyDiary(), sessions: [last, skipped, current] }
  expect(recommendation(diary, current, press)).toMatchObject({ kg: 62.5, reps: 6 })
  expect(reviewExercises(diary, skipped)).toEqual([])
})

it('сравнивает только рабочие веса и учитывает дискомфорт на разминке при выборе цели', () => {
  const last = workout(10, [set(11, 45), set(12, 20, { warmup: true })])
  const skipped = workout(20, [set(21, 25, { warmup: true })])
  const current = workout(30, [set(31, 50), set(32, 30, { warmup: true, effort: 'pain' })])
  const diary = { ...emptyDiary(), sessions: [last, skipped, current] }
  const [item] = reviewExercises(diary, current)
  expect(item.previous?.kg).toBe(45)
  expect(item.last.kg).toBe(50)
  expect(item.next).toBeUndefined()
  expect(item.reason).toContain('замену')
})

it('применяет ограничения даже при дискомфорте в единственном разминочном подходе', () => {
  const current = { ...workout(10, [set(11, 35, { warmup: true, effort: 'pain' })]), endedAt: undefined }
  const diary = { ...emptyDiary(), sessions: [current] }
  expect(workoutSummary(diary, [current])).toMatchObject({ sets: 0, warmups: 1, tonnage: 0, records: 0 })
  expect(recommendation(diary, current, press).reason).toContain('замену')
  const alternatives = substitutes(diary, press, 60, 80)
  expect(alternatives.length).toBeGreaterThan(0)
  for (const item of alternatives) expect(load(item.station, item.kg, 80)).toBeLessThanOrEqual(35 * 0.9)
  const after = { ...diary, sessions: [{ ...current, endedAt: 19 }] }
  expect(recommendation(after, undefined, press).kg).toBeLessThan(35)
})

it.each([true, false])(
  'не переносит команду остановки из прошлого занятия после обычной разминки (прошлая разминка %s)',
  (warmup) => {
    const past = workout(10, [set(11, 50, { warmup, effort: 'pain' })])
    const current = { ...workout(20, [set(21, 35, { warmup: true, effort: 'work' })]), endedAt: undefined }
    const diary = { ...emptyDiary(), sessions: [past, current] }
    const suggestion = recommendation(diary, current, press)
    expect(suggestion).toMatchObject({ kg: 45, reps: 8 })
    expect(suggestion.reason).toContain('В прошлой тренировке')
    expect(suggestion.reason).not.toContain('Прервите')
    current.sets[0].effort = 'pain'
    expect(recommendation(diary, current, press).reason).toContain('Прервите')
  },
)

it('не переносит разминочный вес при замене и не начисляет за разминку усталость', () => {
  const prior = { ...workout(10, [set(11, 26, { stationId: db.id })]), stationIds: [db.id] }
  const warmup = set(12, 12, { stationId: db.id, warmup: true })
  const current = { ...workout(20, [set(21, 20, { warmup: true })]), endedAt: undefined }
  const diary = { ...emptyDiary(), sessions: [{ ...prior, sets: [...prior.sets, warmup] }, current] }
  expect(substitutes(diary, press, 60, 80)[0]).toMatchObject({ station: db, kg: 26, trial: false })
})

it('сравнивает по времени с последним завершённым занятием с рабочими подходами', () => {
  const previous = workout(20, [set(21, 50), set(22, 20, { warmup: true })])
  const recent = workout(30, [set(32, 15, { warmup: true })])
  const current = workout(40, [set(41, 45), set(42, 50)])
  const sessions = [previous, workout(10, [set(11, 30)]), recent, current, workout(60, [set(61, 70)])]
  const diary = { ...emptyDiary(), sessions }
  expect(compareWorkouts(diary, current)).toMatchObject({
    at: 20,
    previous: { sets: 1, tonnage: 600 },
    current: { sets: 2, tonnage: 1140 },
  })
  expect(compareWorkouts(diary, recent)).toBeUndefined()
  expect(compareWorkouts(diary, sessions[1])).toBeUndefined()
})
