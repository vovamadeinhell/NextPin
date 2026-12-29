import { expect, it } from 'vitest'
import { reviewExercises } from '../src/domain/review'
import { previousWorkEntry, previousWorkSet } from '../src/programs'
import type { Session, WorkoutSet } from '../src/model'
import { emptyDiary } from '../src/state'

function set(at: number, kg: number, stationId = 'chest-press', reps = 10): WorkoutSet {
  return { at, id: 'set-' + at, stationId, kg, reps, effort: 'work', bodyKg: 80 }
}
function session(startedAt: number, sets: WorkoutSet[]): Session {
  return {
    id: 'session-' + startedAt,
    name: 'Тест',
    startedAt,
    endedAt: startedAt + 9,
    sets,
    stationIds: [...new Set(sets.map((s) => s.stationId))],
  }
}

it('сравнивает последние подходы только на том же тренажёре и до выбранной даты', () => {
  const workout = session(30, [set(31, 60), set(32, 60, undefined, 9), set(33, 16, 'db-press')])
  const diary = {
    ...emptyDiary(),
    sessions: [
      session(10, [set(11, 60), set(12, 55, undefined, 11)]),
      session(20, [set(21, 70, 'pulldown')]),
      workout,
      session(40, [set(41, 65), set(42, 18, 'db-press')]),
    ],
  }
  const [press, pair] = reviewExercises(diary, workout)
  expect(press.previous).toMatchObject({ kg: 55, reps: 11 })
  expect(press.last).toMatchObject({ kg: 60, reps: 9 })
  expect(press.next).toEqual({ kg: 60, reps: 10 })
  expect(pair.previous).toBeUndefined()
  expect(pair.last).toMatchObject({ kg: 16, loadKg: 32 })
})

it('учитывает противовес, шаг и дискомфорт даже в первом подходе', () => {
  const workout = session(10, [set(11, 30, 'assisted', 12), set(12, 30, 'assisted', 12), set(13, 30, 'assisted', 12)])
  const diary = { ...emptyDiary(), sessions: [workout] }
  const [item] = reviewExercises(diary, workout)
  expect(item.last.loadKg).toBe(50)
  expect(item.next).toEqual({ kg: 25, reps: 8 })
  workout.sets[0].effort = 'pain'
  const [updated] = reviewExercises(diary, workout)
  expect(updated.next).toBeUndefined()
  expect(updated.reason).toContain('замену')
})

it('не строит итоги для пустых и активных тренировок', () => {
  const empty = session(10, [])
  const active = { ...session(20, [set(21, 40)]), endedAt: undefined }
  const diary = { ...emptyDiary(), sessions: [empty, active] }
  expect(reviewExercises(diary, empty)).toEqual([])
  expect(reviewExercises(diary, active)).toEqual([])
})

it('для ночного занятия сохраняет дату начала отдельно от времени последнего рабочего подхода', () => {
  const start = new Date(2026, 11, 28, 23, 50).getTime()
  const afterMidnight = new Date(2026, 11, 29, 0, 5).getTime()
  const last = set(afterMidnight, 22.5, 'chest-press', 11)
  const past = session(start, [set(start + 1, 20), last, { ...set(afterMidnight + 1, 15), warmup: true }])
  past.endedAt = afterMidnight + 2
  const now = afterMidnight + 3600000
  const current = session(now, [set(now + 1, 30)])
  const diary = { ...emptyDiary(), sessions: [past, current] }
  const [item] = reviewExercises(diary, current)
  expect(item.previous).toMatchObject({ sessionId: past.id, startedAt: start, at: afterMidnight, kg: 22.5, reps: 11 })
  expect(previousWorkEntry(diary, last.stationId, now)).toEqual({ set: last, startedAt: start })
  expect(previousWorkSet(diary, last.stationId, now)).toBe(last)
})
