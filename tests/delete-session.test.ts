import { describe, expect, it } from 'vitest'
import { InvalidOperation, Journal } from '../server/store.ts'
import { workoutSummary } from '../src/anatomy/summary.ts'
import { catalog } from '../src/domain/catalog.ts'
import { exerciseStats, visitCalendar } from '../src/domain/statistics.ts'
import type { Session } from '../src/model.ts'
import { lastWorkout, previousWorkSet } from '../src/programs.ts'
import { project, reconcile } from '../src/queue.ts'
import { active, apply, emptyDiary, restDeadline, validateDiary } from '../src/state.ts'

const stationId = 'chest-press'
const station = catalog.find((s) => s.id === stationId)!
const start = Date.UTC(2026, 5, 15, 12)
function workout(id: string, startedAt: number, kg: number) {
  return {
    id,
    startedAt,
    endedAt: startedAt + 30000,
    name: 'Верх тела',
    stationIds: [stationId],
    sets: [{ id: id + '-1', stationId, kg, reps: 9, at: startedAt + 20000, bodyKg: 80, effort: 'work' as const }],
  }
}
const previous = workout('previous', start, 25)
const target: Session & { endedAt: number } = workout('target', start + 60000, 27.5)
target.sets.unshift({ ...target.sets[0], id: 'warmup', at: target.startedAt + 10000, kg: 20, warmup: true })
const current = { ...workout('current', start + 120000, 35), endedAt: undefined }
const action = { type: 'deleteSession' as const, sessionId: target.id, endedAt: target.endedAt }
const diary = validateDiary({
  ...emptyDiary(),
  sessions: [previous, target, current],
  programs: [{ id: 'plan', name: 'Верх тела', exercises: [{ stationId, sets: 3, minReps: 8, maxReps: 12, rest: 90 }] }],
  measurements: [{ at: start - 1000, bodyKg: 80 }],
  setups: { [stationId]: { seat: 3 } },
  restNotifications: true,
})

describe('Удаление завершённой тренировки', () => {
  it('удаляет все подходы выбранной записи, сохраняет соседние записи, таймер, программы, замеры и посадку', () => {
    const updated = apply(diary, action)
    expect(updated).toEqual({ ...diary, sessions: [previous, current] })
    expect(validateDiary(updated)).toEqual(updated)
    expect(restDeadline(updated)).toBe(restDeadline(diary))
    expect(active(updated)).toBe(active(diary))
    expect(diary.sessions).toHaveLength(3)
    expect(lastWorkout(updated)).toEqual(previous)
    expect(previousWorkSet(updated, stationId)?.kg).toBe(25)
    expect(visitCalendar(updated.sessions, start).days.find((d) => d.visits)).toMatchObject({ visits: 1 })
    expect(exerciseStats(updated.sessions, station).records?.weight.value).toBe(25)
    expect(workoutSummary(diary, [previous, target])).toMatchObject({ sets: 2, warmups: 1, tonnage: 472.5, records: 1 })
    expect(workoutSummary(updated, [previous])).toMatchObject({ sets: 1, warmups: 0, tonnage: 225, records: 0 })
  })

  it('проверяет ID и время завершения, не принимает отмену активной или пустой записи', () => {
    for (const invalid of [
      { ...action, sessionId: current.id },
      { ...action, sessionId: 'missing' },
      { ...action, endedAt: previous.endedAt },
    ])
      expect(() => apply(diary, invalid)).toThrow()
    expect(() => apply({ ...diary, sessions: [{ ...target, sets: [] }] }, action)).toThrow()
    expect(() => apply(diary, { type: 'discardEmpty', sessionId: target.id, endedAt: target.endedAt })).toThrow()
    expect(() => apply(apply(diary, action), action)).toThrow()
  })

  it('удаляет последнюю тренировку из очереди, не переносит удаление поверх чужой правки', () => {
    const base = { revision: 100, diary: { ...emptyDiary(), sessions: [target] } }
    const pending = [{ action, operationId: 'delete' }]
    expect(project({ base, pending })).toEqual(emptyDiary())
    const changed = apply(base.diary, {
      type: 'editSet',
      sessionId: target.id,
      setId: 'target-1',
      kg: 30,
      reps: 10,
      effort: 'work',
    })
    expect(reconcile({ base, pending }, { revision: 101, diary: changed }, false)).toBeNull()
  })

  it('проверяет версию, безопасно повторяет операцию и сохраняет дневник другого пользователя', () => {
    const db = new Journal(':memory:', () => diary)
    try {
      const revision = db.read(1).revision
      const request = { operationId: 'remove', revision, action }
      expect(() => db.commit(1, { ...request, action: { type: 'deleteSession', sessionId: current.id } })).toThrow(
        InvalidOperation,
      )
      expect(() => db.commit(1, { ...request, action: { ...action, sessionId: current.id } })).toThrow(InvalidOperation)
      expect(db.commit(1, { ...request, revision: revision + 1 }).status).toBe(409)
      const saved = db.commit(1, request)
      expect(saved.status).toBe(200)
      expect(saved.snapshot.diary.sessions).toEqual([previous, current])
      expect(db.commit(1, request)).toEqual(saved)
      expect(db.read(2).diary).toEqual(diary)
    } finally {
      db.close()
    }
  })
})
