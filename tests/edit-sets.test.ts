import { describe, expect, it } from 'vitest'
import { InvalidOperation, Journal } from '../server/store.ts'
import { decode, encode } from '../src/backup.ts'
import { catalog } from '../src/domain/catalog.ts'
import type { Diary, Session, WorkoutSet } from '../src/model.ts'
import { nextExercise, previousWorkSet } from '../src/programs.ts'
import { project, reconcile } from '../src/queue.ts'
import {
  active,
  apply,
  emptyDiary,
  ExerciseStoppedError,
  restDeadline,
  stoppedForPain,
  validateDiary,
} from '../src/state.ts'

const sessionId = 'training'
const stationId = 'pulldown'
const pull = catalog.find((s) => s.id === stationId)!
const entry = (at: number, extra: Partial<WorkoutSet> = {}): WorkoutSet => ({
  id: 'set-' + at,
  stationId,
  at,
  bodyKg: 80,
  kg: 45,
  reps: 10,
  effort: 'work',
  ...extra,
})
const edit = { type: 'editSet', sessionId, setId: 'set-10', kg: 47.5, reps: 11, effort: 'easy' } as const
const log = (set: WorkoutSet) => ({ type: 'log', sessionId, set }) as const
const finish = { type: 'finish', sessionId, at: 30 } as const
const diary = () => apply(apply(emptyDiary(), log(entry(10))), log(entry(20)))

describe('Правка подхода', () => {
  it('меняет только поля выбранного подхода и сохраняет порядок, старый снимок и таймер', () => {
    const original = apply(diary(), { type: 'adjustRest', sessionId, setId: 'set-20', until: 90000 })
    const before = structuredClone(original)
    const corrected = apply(original, { ...edit, warmup: true })
    expect(active(corrected)?.sets).toEqual([
      entry(10, { kg: 47.5, reps: 11, effort: 'easy', warmup: true }),
      entry(20),
    ])
    expect(restDeadline(corrected)).toBe(90000)
    expect(original).toEqual(before)
    expect(active(apply(corrected, edit))?.sets[0].warmup).toBeFalsy()
    expect(validateDiary(corrected)).toEqual(corrected)
  })

  it('разрешает правку старой записи со скрытым тренажёром и сохраняет текущее занятие', () => {
    const closed = apply(diary(), finish)
    const hidden = apply(closed, { type: 'hide', stationId, hidden: true })
    const current = apply(hidden, { ...log(entry(40, { stationId: 'chest-press' })), sessionId: 'other' })
    const corrected = apply(current, { ...edit, effort: 'pain' })
    expect(corrected.sessions[0]).toEqual({
      ...closed.sessions[0],
      sets: [entry(10, { kg: 47.5, reps: 11, effort: 'pain' }), entry(20)],
    })
    expect(active(corrected)).toEqual(active(current))
    expect(restDeadline(corrected)).toBe(restDeadline(current))
    expect(corrected.hidden).toEqual([stationId])
    expect(() => apply(current, { ...edit, sessionId: 'other' })).toThrow()
    expect(() => apply(current, { ...edit, setId: 'set-40' })).toThrow()
  })

  it('проверяет противовес по замеру на момент подхода, даже после изменения массы тела', () => {
    const measured = apply(emptyDiary(), { type: 'measure', value: { at: 1, bodyKg: 80 } })
    const original = apply(measured, log(entry(10, { stationId: 'assisted', kg: 35 })))
    const lighter = apply(original, { type: 'measure', value: { at: 20, bodyKg: 65 } })
    const corrected = apply(lighter, { ...edit, kg: 75 })
    expect(active(corrected)?.sets[0]).toEqual(entry(10, { stationId: 'assisted', kg: 75, reps: 11, effort: 'easy' }))
    expect(validateDiary(corrected)).toEqual(corrected)
    const heavier = apply(original, { type: 'measure', value: { at: 20, bodyKg: 90 } })
    expect(() => apply(heavier, { ...edit, kg: 80 })).toThrow()
  })

  it('блокирует новые подходы после исправления оценки, учитывая все отметки дискомфорта', () => {
    const stopped = apply(diary(), { ...edit, warmup: true, effort: 'pain' })
    expect(stoppedForPain(active(stopped), stationId)).toBe(true)
    expect(restDeadline(stopped)).toBe(0)
    expect(() => apply(stopped, log(entry(40)))).toThrow(ExerciseStoppedError)
    expect(() => apply(stopped, log(entry(15, { warmup: true })))).toThrow(ExerciseStoppedError)
    const twice = apply(stopped, { ...edit, setId: 'set-20', effort: 'pain' })
    const once = apply(twice, edit)
    expect(() => apply(once, log(entry(40)))).toThrow(ExerciseStoppedError)
    const corrected = apply(once, { ...edit, setId: 'set-20' })
    expect(stoppedForPain(active(corrected), stationId)).toBe(false)
    expect(active(apply(corrected, log(entry(40))))?.sets).toHaveLength(3)
  })
})

describe('Журнал правок', () => {
  it('отклоняет ошибки схемы, веса и ссылок, сохраняя ревизию и возможность повтора', () => {
    const db = new Journal(':memory:', diary)
    try {
      const before = db.read(1)
      const operation = { operationId: 'fix', revision: before.revision, action: edit }
      for (const invalid of [
        { kg: -1 },
        { kg: 52.3 },
        { kg: Number.NaN },
        { reps: 0 },
        { reps: 1.5 },
        { reps: 101 },
        { effort: 'unknown' },
        { warmup: 'true' },
        { sessionId: 'missing' },
        { setId: 'missing' },
      ]) {
        expect(() => db.commit(1, { ...operation, action: { ...edit, ...invalid } })).toThrow(InvalidOperation)
        expect(db.read(1)).toEqual(before)
      }
      const result = db.commit(1, operation)
      expect(result.status).toBe(200)
      expect(result.snapshot.revision).toBe(before.revision + 1)
      expect(db.commit(1, operation)).toEqual(result)
      expect(() => db.commit(1, { ...operation, action: { ...edit, warmup: true } })).toThrow(InvalidOperation)
      expect(db.read(1)).toEqual(result.snapshot)
      expect(db.read(2).diary).toEqual(before.diary)
    } finally {
      db.close()
    }
  })

  it('при конфликте не перезаписывает чужие исправления и не переносит устаревшую правку автоматически', () => {
    const db = new Journal(':memory:', diary)
    try {
      const base = db.read(1)
      const local = { operationId: 'app', action: edit }
      const pending = { base, pending: [local] }
      expect(active(project(pending))?.sets[0].kg).toBe(47.5)
      const other = { operationId: 'chat', revision: base.revision, action: { ...edit, kg: 55 } }
      const first = db.commit(1, other)
      expect(first.status).toBe(200)
      const conflict = db.commit(1, { ...local, revision: base.revision })
      expect(conflict).toEqual({ status: 409, snapshot: first.snapshot })
      expect(reconcile(pending, conflict.snapshot, false)).toBeNull()
      expect(active(db.read(1).diary)?.sets[0].kg).toBe(55)
      const later = db.commit(1, { ...local, revision: first.snapshot.revision })
      expect(later.status).toBe(200)
      expect(db.commit(1, other)).toEqual(later)
      expect(active(db.read(1).diary)?.sets[0].kg).toBe(47.5)
    } finally {
      db.close()
    }
  })

  it.each(['csv', 'json'] as const)('сохраняет старые и исправленные подходы при экспорте и импорте %s', (format) => {
    const old = decode(encode(diary(), format))
    expect(active(old)?.sets[0]).not.toHaveProperty('warmup')
    const corrected = apply(apply(old, finish), { ...edit, warmup: true })
    const copy = decode(encode(corrected, format))
    expect(apply(emptyDiary(), { type: 'import', diary: copy })).toEqual(corrected)
    expect(copy.sessions[0].sets).toEqual([entry(10, { kg: 47.5, reps: 11, effort: 'easy', warmup: true }), entry(20)])
  })
})

it('сверяет прошлый результат с рабочими подходами завершённых занятий на выбранный момент', () => {
  const first = apply(diary(), finish)
  const second = apply(first, { ...log(entry(40)), sessionId: 'second' })
  const closed = apply(second, { ...finish, sessionId: 'second', at: 50 })
  const current = apply(closed, { ...log(entry(60)), sessionId: 'third' })
  expect(previousWorkSet(current, stationId)).toEqual(entry(40))
  expect(previousWorkSet(current, stationId, 40)).toEqual(entry(20))
  expect(previousWorkSet(current, stationId, 10)).toBeUndefined()
  expect(previousWorkSet(current, 'chest-press')).toBeUndefined()
  const warmup = apply(current, { ...edit, sessionId: 'second', setId: 'set-40', warmup: true })
  expect(previousWorkSet(warmup, stationId)).toEqual(entry(20))
  const older = apply(warmup, { ...edit, setId: 'set-20', warmup: true })
  expect(previousWorkSet(older, stationId)).toEqual(entry(10))
})

it('пересчитывает следующее упражнение после правки и обходит по кругу выполненные и остановленные станции', () => {
  const stationIds = ['chest-press', stationId, 'leg-press', 'triceps']
  const goal = { sets: 1, minReps: 8, maxReps: 12, rest: 120 }
  const session: Session = {
    id: sessionId,
    startedAt: 1,
    name: 'План',
    stationIds,
    goals: Object.fromEntries(stationIds.map((id) => [id, goal])),
    sets: [
      entry(5, { stationId: 'leg-press', kg: 95 }),
      entry(7, { stationId: 'triceps', effort: 'pain', warmup: true }),
      entry(10, { warmup: true }),
    ],
  }
  const plan = validateDiary({ ...emptyDiary(), sessions: [session] })
  const next = (d: Diary) => nextExercise(active(d)!, pull, catalog)?.id
  expect(next(plan)).toBeUndefined()
  const done = apply(plan, edit)
  expect(next(done)).toBe('chest-press')
  expect(next(apply(done, { ...edit, effort: 'pain' }))).toBeUndefined()
  expect(next(apply(done, { ...edit, setId: 'set-5', warmup: true, kg: 95 }))).toBe('leg-press')
  expect(next(apply(done, log(entry(15, { warmup: true }))))).toBeUndefined()
  const complete = apply(done, log(entry(20, { stationId: 'chest-press' })))
  expect(
    nextExercise(
      active(complete)!,
      catalog.find((s) => s.id === 'chest-press')!,
      catalog,
    ),
  ).toBeUndefined()
})
