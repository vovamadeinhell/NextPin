import { describe, expect, it } from 'vitest'
import { InvalidOperation, Journal } from '../server/store.ts'
import type { WorkoutSet } from '../src/model.ts'
import { goalFor, nextExercise } from '../src/programs.ts'
import { project, reconcile } from '../src/queue.ts'
import { active, apply, emptyDiary, restDeadline, stations, validateDiary } from '../src/state.ts'

const sessionId = 'today'
const stationId = 'pulldown'
const remove = { type: 'removeExercise', sessionId, stationId } as const
const start = { type: 'startProgram', programId: 'upper', sessionId, at: 10 } as const
const program = {
  id: start.programId,
  name: 'Верх тела',
  exercises: [
    { stationId: 'chest-press', sets: 1, minReps: 8, maxReps: 10, rest: 120 },
    { stationId, sets: 4, minReps: 6, maxReps: 8, rest: 180 },
    { stationId: 'row', sets: 2, minReps: 10, maxReps: 12, rest: 60 },
  ],
}
const log = (extra: Partial<WorkoutSet> = {}) =>
  ({
    type: 'log',
    sessionId,
    set: { id: 'pull', stationId, at: 20, bodyKg: 80, kg: 45, reps: 8, effort: 'work', ...extra },
  }) as const
const press = log({ id: 'press', stationId: 'chest-press', at: 30 })
const plan = () => apply(apply(emptyDiary(), { type: 'saveProgram', program }), start)

describe('Убрать упражнение из текущего плана', () => {
  it('убирает только выбранную станцию и её цель, сохраняя историю, программу, зал и отдых', () => {
    const past = apply(apply(plan(), log()), { type: 'finish', sessionId, at: 25 })
    const setup = apply(past, { type: 'setup', stationId, setup: { seat: 4 } })
    const configured = apply(setup, { type: 'stackProfile', stationId, profile: { kind: 'matrix240' } })
    const current = apply(configured, { ...start, sessionId: 'next', at: 26 })
    const logged = apply(current, { ...press, sessionId: 'next' })
    const diary = apply(logged, { type: 'adjustRest', sessionId: 'next', setId: 'press', until: 95000 })
    const before = structuredClone(diary)
    const after = apply(diary, { ...remove, sessionId: 'next' })
    const original = active(before)!
    const goals = { ...original.goals }
    delete goals[stationId]
    expect(after).toEqual({
      ...before,
      sessions: [before.sessions[0], { ...original, stationIds: ['chest-press', 'row'], goals }],
    })
    expect(diary).toEqual(before)
    expect(restDeadline(after)).toBe(95000)
    expect(validateDiary(after)).toEqual(after)
    const equipment = stations(after)
    const chest = equipment.find((s) => s.id === 'chest-press')!
    expect(nextExercise(active(after)!, chest, equipment)?.id).toBe('row')
    const closed = apply(after, { type: 'finish', sessionId: 'next', at: 40 })
    const repeated = apply(closed, { type: 'repeatLast', sessionId: 'repeat', at: 50 })
    expect(active(repeated)?.stationIds).toEqual(['chest-press', 'row'])
    const restarted = apply(closed, { ...start, sessionId: 'again', at: 50 })
    expect(active(restarted)?.goals?.[stationId]?.sets).toBe(4)
  })

  it('позволяет вернуть упражнение в конец без удалённой цели', () => {
    const removed = apply(plan(), remove)
    expect(() => apply(removed, remove)).toThrow()
    const added = apply(removed, { type: 'add', sessionId, stationId })
    expect(active(added)?.stationIds).toEqual(['chest-press', 'row', stationId])
    const pull = stations(added).find((s) => s.id === stationId)!
    expect(goalFor(active(added), pull)).toEqual(goalFor(undefined, pull))
    expect(active(apply(added, log()))?.sets).toEqual([log().set])
  })

  it('в свободной тренировке оставляет последнюю станцию до явной отмены пустой тренировки', () => {
    const free = apply(emptyDiary(), {
      type: 'start',
      session: { id: sessionId, startedAt: 10, name: 'Свободная', stationIds: [stationId, 'row'], sets: [] },
    })
    const last = apply(free, remove)
    expect(active(last)?.stationIds).toEqual(['row'])
    expect(() => apply(last, { ...remove, stationId: 'row' })).toThrow()
    expect(apply(last, { type: 'discardEmpty', sessionId })).toEqual(emptyDiary())
  })

  it.each([
    { effort: 'work' },
    { effort: 'work', warmup: true },
    { effort: 'pain' },
    { effort: 'pain', warmup: true },
  ] as const)('не убирает станцию с подходом %j, даже если последним записано другое упражнение', (extra) => {
    const diary = apply(apply(plan(), log(extra)), press)
    expect(() => apply(diary, remove)).toThrow()
    const cleared = apply(diary, { type: 'remove', sessionId, setId: 'pull' })
    const after = apply(cleared, remove)
    expect(active(after)?.sets).toEqual([press.set])
    expect(active(after)?.stationIds).toEqual(['chest-press', 'row'])
  })

  it('отклоняет неверную сессию, станцию вне плана и изменение завершённой тренировки', () => {
    const diary = plan()
    expect(() => apply(emptyDiary(), remove)).toThrow()
    expect(() => apply(diary, { ...remove, sessionId: 'other' })).toThrow()
    for (const id of ['fly', 'unknown', '']) expect(() => apply(diary, { ...remove, stationId: id })).toThrow()
    const closed = apply(apply(diary, press), { type: 'finish', sessionId, at: 40 })
    expect(() => apply(closed, remove)).toThrow()
    expect(() => apply(apply(closed, { ...start, sessionId: 'new', at: 50 }), remove)).toThrow()
  })

  it('не применяет офлайн-удаление поверх подхода из чата и не возвращает удалённую станцию устаревшей записью', () => {
    const db = new Journal(':memory:', plan)
    try {
      const base = db.read(1)
      const app = { operationId: 'app', action: remove }
      const chat = { operationId: 'chat', action: log() }
      const ledger = { base, pending: [app] }
      expect(active(project(ledger))?.stationIds).not.toContain(stationId)
      const saved = db.commit(1, { ...chat, revision: base.revision })
      expect(saved.status).toBe(200)
      const conflict = db.commit(1, { ...app, revision: base.revision })
      expect(conflict).toEqual({ status: 409, snapshot: saved.snapshot })
      expect(reconcile(ledger, conflict.snapshot, false)).toBeNull()
      expect(() => db.commit(1, { ...app, revision: saved.snapshot.revision })).toThrow(InvalidOperation)
      expect(db.read(1)).toEqual(saved.snapshot)

      const other = db.read(2)
      const removed = db.commit(2, { ...app, revision: other.revision })
      expect(removed.status).toBe(200)
      expect(reconcile({ base: other, pending: [chat] }, removed.snapshot, false)).toBeNull()
      expect(active(db.read(2).diary)?.stationIds).not.toContain(stationId)
    } finally {
      db.close()
    }
  })
})
