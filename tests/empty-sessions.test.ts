import { describe, expect, it } from 'vitest'
import { InvalidOperation, Journal } from '../server/store.ts'
import type { Session } from '../src/model.ts'
import { project, reconcile } from '../src/queue.ts'
import { active, apply, emptyDiary, validateDiary, type Action } from '../src/state.ts'

const session: Session = {
  id: 'current',
  startedAt: 100,
  stationIds: ['pulldown'],
  name: 'Свободная тренировка',
  sets: [],
}
const current = apply(emptyDiary(), { type: 'start', session })
const log: Action = {
  type: 'log',
  sessionId: session.id,
  set: { id: 'one', stationId: 'pulldown', kg: 50, reps: 10, effort: 'work', bodyKg: 0, at: 120 },
}
const cancel: Action = { type: 'discardEmpty', sessionId: session.id }
const finish: Action = { type: 'finish', sessionId: session.id, at: 130 }

describe('Пустые тренировки', () => {
  it('позволяет отменить пустой план и тренировку после удаления последнего подхода', () => {
    expect(apply(current, cancel)).toEqual(emptyDiary())
    const withSet = apply(current, log)
    const removed = apply(withSet, { type: 'remove', sessionId: session.id, setId: log.set.id })
    expect(active(removed)).toEqual(session)
    expect(apply(removed, cancel)).toEqual(emptyDiary())
    expect(active(withSet)?.sets).toEqual([log.set])
  })

  it('воспроизводит старую очередь завершения без добавления пустой записи в историю', () => {
    const base = { revision: 1, diary: current }
    const pending = [{ operationId: 'old-finish', action: finish }]
    expect(project({ base, pending })).toEqual(emptyDiary())
    expect(() => apply(current, { ...finish, at: session.startedAt - 1 })).toThrow()
  })

  it('удаляет из истории одну указанную запись и сохраняет текущую тренировку и настройки', () => {
    const first = { ...session, id: 'first', startedAt: 1, endedAt: 2 }
    const second = { ...session, id: 'second', startedAt: 3, endedAt: 4 }
    const diary = validateDiary({
      ...current,
      setups: { pulldown: { seat: 4 } },
      sessions: [first, second, session],
    })
    const remove: Action = { type: 'discardEmpty', sessionId: first.id, endedAt: first.endedAt }
    const next = apply(diary, remove)
    expect(next).toEqual({ ...diary, sessions: [second, session] })
    expect(() => apply(next, remove)).toThrow()
    expect(() => apply(diary, { ...remove, endedAt: second.endedAt })).toThrow()
    expect(() => apply(diary, { ...cancel, sessionId: first.id })).toThrow()
    expect(() => apply(diary, { ...remove, sessionId: session.id })).toThrow()
  })

  it('защищает активную и завершённую тренировки с подходами при конфликте с чатом', () => {
    const withSet = apply(current, log)
    const finished = apply(withSet, finish)
    expect(() => apply(withSet, cancel)).toThrow()
    expect(() => apply(finished, { ...cancel, endedAt: finish.at })).toThrow()
    const pending = [{ operationId: 'cancel', action: cancel }]
    const base = { revision: 1, diary: current }
    expect(reconcile({ base, pending }, { revision: 2, diary: withSet }, false)).toBeNull()
  })

  it('проверяет наличие подходов на сервере и безопасно повторяет подтверждённую отмену', () => {
    const db = new Journal(':memory:')
    try {
      const submit = (action: Action, operationId: string) =>
        db.commit(1, { action, operationId, revision: db.read(1).revision })
      submit({ type: 'start', session }, 'start')
      submit(log, 'log')
      expect(() => submit(cancel, 'invalid')).toThrow(InvalidOperation)
      submit({ type: 'remove', sessionId: session.id, setId: log.set.id }, 'remove')
      const request = { revision: db.read(1).revision, action: cancel, operationId: 'discard' }
      const saved = db.commit(1, request)
      expect(saved.snapshot.diary).toEqual(emptyDiary())
      expect(db.commit(1, request)).toEqual(saved)
    } finally {
      db.close()
    }
  })
})
