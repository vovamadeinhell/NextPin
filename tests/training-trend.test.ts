import { expect, it } from 'vitest'
import { workoutSummary } from '../src/anatomy/summary.ts'
import { catalog, load, quickParse, setupFields, substitutes } from '../src/domain/index.ts'
import { compareWorkouts, reviewExercises } from '../src/domain/review.ts'
import { deloadSuggestion } from '../src/domain/trainingTrend.ts'
import type { Diary, Session, WorkoutSet } from '../src/model.ts'
import { previousWorkSet } from '../src/programs.ts'
import { recommendation } from '../src/recommendation.ts'
import { emptyDiary } from '../src/state.ts'

const day = 86_400_000
const now = new Date(2026, 9, 20, 12).getTime()
const station = (id: string) => catalog.find((s) => s.id === id)!
const press = station('chest-press')
const assisted = station('assisted')
const failure = { effort: 'failure' } as const
function visit(ago: number, changes: Partial<WorkoutSet> = {}): Session {
  const startedAt = now - ago * day
  return {
    id: 'workout-' + ago,
    name: 'Тренировка',
    startedAt,
    endedAt: startedAt + 60_000,
    stationIds: [changes.stationId ?? press.id],
    sets: Array.from({ length: 3 }, (_, i) => ({
      id: 'set-' + ago + '-' + i,
      at: startedAt + i * 1000,
      stationId: press.id,
      kg: 60,
      bodyKg: 80,
      reps: 10,
      effort: 'work',
      ...changes,
    })),
  }
}
function active(deload = false): Session {
  return { ...visit(0), endedAt: undefined, sets: [], deload }
}
function diary(...sessions: Session[]): Diary {
  return { ...emptyDiary(), measurements: [{ at: now - 60 * day, bodyKg: 80 }], sessions }
}

it('снижает старт на одну ступень после двух отказов в разные дни и совпадает с итогами даже при перестановке истории', () => {
  const latest = visit(1, failure)
  const d = diary(latest, visit(5, failure), visit(3, { warmup: true }))
  expect(recommendation(d, active(), press)).toMatchObject({ kg: 57.5, reps: 8 })
  expect(reviewExercises(d, latest)[0].next).toEqual({ kg: 57.5, reps: 8 })
  expect(deloadSuggestion(d, now)).toContain('до отказа')
  expect(recommendation(diary(latest), active(), press).kg).toBe(60)
  expect(recommendation(diary(visit(1.1, failure), latest), active(), press).kg).toBe(60)
  expect(deloadSuggestion(diary(visit(1.1, failure), latest), now)).toBeUndefined()
  expect(deloadSuggestion(diary(visit(25, failure), latest), now)).toBeUndefined()
  expect(deloadSuggestion({ ...d, hidden: [press.id] }, now)).toBeUndefined()
  expect(deloadSuggestion(diary(visit(1, { kg: 55, ...failure }), visit(2, failure)), now)).toBeUndefined()
})

it('отмечает возможный застой по четырём датам и сбрасывает серию при смене цели, шкалы, дискомфорте и облегчённой неделе', () => {
  const flat = [22, 15, 8, 1].map((ago) => visit(ago))
  const d = diary(...flat)
  expect(deloadSuggestion(d, now)).toContain('застой')
  expect(recommendation(d, active(), press).reason).toContain('застой')
  expect(reviewExercises(d, flat[3])[0].reason).toContain('застой')
  const profile = { kind: 'labels', labels: [50, 60] } as const
  for (const middle of [
    { ...flat[1], deload: true },
    { ...flat[1], goals: { [press.id]: { sets: 2, minReps: 8, maxReps: 12, rest: 90 } } },
    visit(15, { stackProfile: { ...profile, labels: [...profile.labels] } }),
    visit(15, { warmup: true, effort: 'pain' }),
    visit(15, { kg: 55 }),
    visit(15, { warmup: true }),
  ]) {
    const changed = diary(flat[0], middle, flat[2], flat[3])
    expect(deloadSuggestion(changed, now)).toBeUndefined()
    expect(recommendation(changed, active(), press).reason).not.toContain('застой')
  }
  expect(deloadSuggestion({ ...d, deloadUntil: now + day }, now)).toBeUndefined()
  expect(deloadSuggestion(d, now + 20 * day)).toBeUndefined()
})

it('отделяет залы при подсказке первого веса, сравнении, выборе замены и поиске застоя', () => {
  const other = { ...visit(1, { kg: 90 }), gymId: 'other' }
  const another = { ...visit(2, { kg: 90 }), gymId: 'other' }
  const d = diary(visit(3), another, other)
  expect(previousWorkSet(d, press.id)?.kg).toBe(60)
  expect(recommendation(d, active(), press).kg).toBe(60)
  expect(reviewExercises(d, another)[0].previous).toBeUndefined()
  expect(reviewExercises(d, other)[0].previous?.kg).toBe(90)
  expect(compareWorkouts(d, another)).toBeUndefined()
  expect(recommendation(diary(other), active(), press).kg).toBe(press.defaultKg)
  const abroad = { ...d, gym: { id: 'other', name: 'Второй зал' } }
  expect(previousWorkSet(abroad, press.id)?.kg).toBe(90)
  expect(recommendation(abroad, { ...active(), gymId: 'other' }, press).kg).toBe(90)
  expect(substitutes(diary(other), station('db-press'), 20, 80).find((x) => x.station.id === press.id)?.trial).toBe(
    true,
  )
  expect(deloadSuggestion(diary(visit(22), visit(15), visit(8), { ...visit(1), gymId: 'other' }), now)).toBeUndefined()
})

it('считает рекорды для каждого зала отдельно при общем тоннаже месяца', () => {
  const homeFirst = visit(4)
  const otherFirst = { ...visit(3, { kg: 90 }), gymId: 'other' }
  const homeBest = { ...visit(2, { kg: 65 }), gymId: 'home' }
  const otherBest = { ...visit(1, { kg: 95 }), gymId: 'other' }
  const d = diary(homeFirst, otherFirst, homeBest, otherBest)
  expect(workoutSummary(d, [homeFirst, otherFirst]).records).toBe(0)
  expect(workoutSummary(d, [homeBest]).records).toBe(1)
  expect(workoutSummary(d, d.sessions)).toMatchObject({ records: 2, tonnage: (60 + 90 + 65 + 95) * 30, sets: 12 })
})

it('снижает нагрузку в начале облегчённой недели, затем удерживает, а после успешной недели возвращает один шаг', () => {
  const prior = visit(8, { reps: 12 })
  const light = { ...visit(2, { kg: 57.5, reps: 8 }), deload: true }
  const d = diary(prior)
  expect(recommendation(d, active(), press).kg).toBe(62.5)
  expect(recommendation(d, active(), press).reason).toContain('уже повышена на один шаг')
  expect(recommendation(d, active(true), press)).toMatchObject({ kg: 57.5, reps: 8, nextKg: 57.5 })
  expect(recommendation(d, light, press)).toMatchObject({ kg: 57.5, reps: 8, nextKg: 57.5 })
  expect(reviewExercises(d, light)[0].next).toEqual({ kg: 57.5, reps: 8 })
  expect(recommendation(diary(prior, light), active(true), press).kg).toBe(57.5)
  expect(recommendation(diary(prior, light), active(), press)).toMatchObject({ kg: 60, reps: 8 })
  expect(recommendation(diary(visit(8, { kg: 75 }), light), active(), press).kg).toBe(60)
  expect(recommendation(diary(visit(8, { effort: 'pain' }), light), active(), press).kg).toBe(57.5)
  expect(recommendation({ ...d, deloadUntil: now + day }, active(), press).kg).toBe(62.5)
})

it('учитывает противовес, ручное значение и отметки нестандартной шкалы', () => {
  const previous = visit(2, { stationId: assisted.id, kg: 35, reps: 12 })
  expect(recommendation(diary(previous), active(true), assisted)).toMatchObject({ kg: 40, reps: 8 })
  expect(recommendation(diary(visit(1, { manualWeight: true, kg: 52.35 })), active(true), press).kg).toBe(52.35)
  const stackProfile = { kind: 'labels' as const, labels: [9, 14, 18, 23, 27] }
  const s = { ...press, stackProfile, defaultKg: 23 }
  expect(recommendation(diary(visit(1, { kg: 23, stackProfile })), active(true), s).kg).toBe(18)
  expect(recommendation(diary(visit(1, { kg: 9, stackProfile })), active(true), s).kg).toBe(9)
  const stop = visit(1, { warmup: true, effort: 'pain' })
  expect(recommendation(diary(stop), active(true), press).kg).toBeLessThan(60)
  expect(recommendation(diary(), { ...stop, deload: true }, press).reason).toContain('Прервите')
})

it('даёт новым упражнениям точные псевдонимы, корректные настройки и вес одной гантели или пары', () => {
  for (const [name, id] of [
    ['румынка', 'bar-rdl'],
    ['армейский жим', 'military'],
    ['становая сумо', 'sumo-deadlift'],
    ['гоблет', 'goblet'],
    ['молоточки', 'db-hammer'],
    ['бицепс на блоке', 'cable-biceps'],
  ])
    expect(quickParse(name + ' 30 на 10', catalog)?.stationId).toBe(id)
  expect(setupFields(station('bar-incline'))).toEqual(['angle'])
  expect(setupFields(station('deadlift'))).toEqual([])
  expect(load(station('goblet'), 18, 80)).toBe(18)
  expect(load(station('db-lunge'), 10, 80)).toBe(20)
})
