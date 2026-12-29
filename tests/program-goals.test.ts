import { expect, it } from 'vitest'
import { advise, catalog } from '../src/domain'
import { reviewExercises } from '../src/domain/review'
import type { Goal, Session, WorkoutSet } from '../src/model'
import { goalFor, repRange } from '../src/programs'
import { recommendation } from '../src/recommendation'
import { emptyDiary } from '../src/state'

const press = catalog.find((s) => s.id === 'chest-press')!
const goal: Goal = { sets: 2, minReps: 4, maxReps: 6, rest: 135 }

function set(at: number, reps: number, effort: WorkoutSet['effort'] = 'work'): WorkoutSet {
  return { id: 'set-' + at, at, stationId: press.id, kg: 60, reps, effort, bodyKg: 80 }
}

function workout(startedAt: number, target: Goal, sets: WorkoutSet[] = []): Session {
  return {
    id: 'session-' + startedAt,
    name: 'Грудь',
    startedAt,
    stationIds: [press.id],
    goals: { [press.id]: target },
    sets,
  }
}

it('подставляет цель только для выбранного упражнения и сохраняет старые значения для свободного занятия', () => {
  const session = workout(10, goal)
  const pull = catalog.find((s) => s.id === 'pulldown')!
  expect(goalFor(session, press)).toEqual(goal)
  expect(goalFor(session, pull)).toEqual({ sets: 3, minReps: 8, maxReps: 12, rest: pull.rest })
  expect(goalFor(undefined, press).rest).toBe(press.rest)
  expect(repRange(goal)).toBe('4–6')
  expect(recommendation(emptyDiary(), session, press).reps).toBe(5)
  expect(recommendation(emptyDiary(), undefined, press).reps).toBe(10)
})

it('при фиксированном числе повторов использует одно значение и повышает вес только после всей серии', () => {
  const fixed = { ...goal, sets: 4, minReps: 15, maxReps: 15 }
  expect(repRange(fixed)).toBe('15')
  expect(advise(press, [], 80, fixed).reps).toBe(15)
  const sets = [1, 2, 3, 4].map((n) => set(n, 15))
  expect(advise(press, sets.slice(0, 3), 80, fixed).nextKg).toBe(60)
  expect(advise(press, sets, 80, fixed)).toMatchObject({ nextKg: 62.5, nextReps: 15 })
})

it('учитывает обе границы диапазона, число подходов, отказ и дискомфорт', () => {
  expect(advise(press, [set(1, 4, 'easy')], 80, goal)).toMatchObject({ kg: 60, reps: 5 })
  expect(advise(press, [set(1, 3)], 80, goal)).toMatchObject({ kg: 52.5, reps: 4 })
  expect(advise(press, [set(1, 5), set(2, 6)], 80, goal).nextKg).toBe(60)
  expect(advise(press, [set(1, 6), set(2, 6)], 80, goal)).toMatchObject({ nextKg: 62.5, nextReps: 4 })
  expect(advise(press, [set(1, 6), set(2, 6, 'failure')], 80, goal)).toMatchObject({ kg: 57.5, nextKg: 60 })
  expect(advise(press, [set(1, 6, 'pain'), set(2, 6), set(3, 6)], 80, goal).nextKg).toBeLessThan(60)
})

it('сверяет итоги со снимком программы и переносит прогрессию в следующую такую же тренировку', () => {
  const last = { ...workout(1, goal, [set(2, 6), set(3, 6)]), endedAt: 4 }
  const diary = { ...emptyDiary(), sessions: [last] }
  expect(reviewExercises(diary, last)[0].next).toEqual({ kg: 62.5, reps: 4 })
  expect(recommendation(diary, workout(5, { ...goal, rest: 60 }), press)).toMatchObject({ kg: 62.5, reps: 4 })
  expect(recommendation(diary, workout(5, goal, [set(6, 5)]), press)).toMatchObject({ kg: 60, reps: 5 })
})

it('изменение программы не превращает старые подходы в выполненную цель задним числом', () => {
  const last = { ...workout(1, { ...goal, sets: 5 }, [set(2, 6), set(3, 6)]), endedAt: 4 }
  const diary = { ...emptyDiary(), sessions: [last] }
  expect(reviewExercises(diary, last)[0].next?.kg).toBe(60)
  expect(recommendation(diary, workout(5, goal), press)).toMatchObject({ kg: 60, reps: 6 })
  last.sets[0].effort = 'pain'
  expect(recommendation(diary, workout(5, goal), press).kg).toBeLessThan(60)
  expect(reviewExercises(diary, last)[0].next).toBeUndefined()
})
