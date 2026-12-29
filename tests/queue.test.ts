import { describe, expect, it } from 'vitest'
import type { Diary, Snapshot } from '../src/model.ts'
import {
  apply,
  active,
  emptyDiary,
  ExerciseStoppedError,
  stoppedForPain,
  validateDiary,
  type Action,
} from '../src/state.ts'
import { decode, encode } from '../src/backup.ts'
import { catalog, seed } from '../src/domain/index.ts'
import { project, reconcile, revisionStride, type Ledger, type Pending } from '../src/queue.ts'

const sessionId = 'session'
const start: Action = {
  type: 'start',
  session: { id: sessionId, startedAt: 1, name: 'Верх', sets: [], stationIds: ['pulldown'] },
}
const base: Snapshot = { revision: 10, diary: apply(emptyDiary(), start) }
const log = (id: string, at: number) =>
  ({
    type: 'log',
    sessionId,
    set: { id, at, stationId: 'pulldown', kg: 57.5, reps: 10, bodyKg: 0, effort: 'work' },
  }) as const

const first: Pending = { operationId: 'mobile1', action: log('mobile-set1', 10) }
const second: Pending = { operationId: 'mobile2', action: log('mobile-set2', 30) }
const local: Ledger = { base, pending: [first, second] }
const chat: Snapshot = { revision: 11, diary: apply(base.diary, log('chat-set', 20)) }
const ids = (diary: Diary) => active(diary)?.sets.map((s) => s.id)

describe('Локальная очередь', () => {
  it('воспроизводит очередь после перезапуска без изменения подтверждённого снимка', () => {
    const saved: Ledger = JSON.parse(JSON.stringify(local))
    expect(project(saved)).toEqual(project(local))
    expect(ids(project(saved))).toEqual(['mobile-set1', 'mobile-set2'])
    expect(ids(saved.base.diary)).toEqual([])
    expect(saved.pending).toHaveLength(2)
    expect(() => project({ ...local, pending: [first, first] })).toThrow()
    expect(() => project({ ...local, pending: [first, { ...second, operationId: first.operationId }] })).toThrow()
  })

  it('досылает оба подхода поверх записи из чата в хронологическом порядке', () => {
    const retry = reconcile(local, chat, false)!
    expect(retry.base.revision).toBe(11)
    expect(retry.pending.map((p) => p.operationId)).toEqual(['mobile1', 'mobile2'])
    expect(ids(project(retry))).toEqual(['mobile-set1', 'chat-set', 'mobile-set2'])
    expect(ids(chat.diary)).toEqual(['chat-set'])
    const remote = { revision: 12, diary: apply(chat.diary, first.action) }
    const acknowledged = reconcile(retry, remote, true)!
    expect(acknowledged.pending).toEqual([second])
    expect(project(acknowledged)).toEqual(project(retry))
    // The same persisted ledger can be replayed after losing the first response.
    expect(reconcile(retry, remote, true)).toEqual(acknowledged)
    const final = { revision: 13, diary: apply(remote.diary, second.action) }
    const done = reconcile(acknowledged, final, true)!
    expect(done.pending).toEqual([])
    expect(ids(project(done))).toEqual(['mobile-set1', 'chat-set', 'mobile-set2'])
  })

  it('не переносит подход в завершённую или новую тренировку', () => {
    const closed = apply(chat.diary, { type: 'finish', sessionId, at: 25 })
    expect(reconcile(local, { revision: 12, diary: closed }, false)).toBeNull()
    expect(
      reconcile(local, { revision: 13, diary: apply(closed, { ...log('later', 50), sessionId: 'new' }) }, false),
    ).toBeNull()
    expect(reconcile(local, { revision: 14, diary: emptyDiary() }, false)).toBeNull()
    expect(reconcile(local, { ...chat, revision: revisionStride }, false)).toBeNull()
    expect(reconcile({ ...local, base: { revision: 10, diary: emptyDiary() } }, chat, false)).toBeNull()
    const switched = apply(chat.diary, { type: 'swap', sessionId, from: 'pulldown', to: 'plate-pull' })
    expect(reconcile(local, { ...chat, diary: switched }, false)).toBeNull()
  })

  it('останавливает конфликт, если повторная отправка изменит посадку или удалит данные', () => {
    const actions: Action[] = [
      { type: 'remove', sessionId, setId: 'chat-set' },
      { type: 'setup', stationId: 'pulldown', setup: { seat: 7 } },
      { ...log('new', 40), setup: { seat: 5 } },
      { type: 'finish', sessionId, at: 50 },
      { type: 'import', diary: emptyDiary() },
    ]
    for (const action of actions) {
      const op = { operationId: 'op', action }
      expect(reconcile({ base, pending: [op] }, chat, false)).toBeNull()
      expect(reconcile({ base, pending: [first, op] }, chat, false)).toBeNull()
      const acknowledged = { revision: 12, diary: apply(chat.diary, first.action) }
      expect(reconcile({ base, pending: [first, op] }, acknowledged, true)).toBeNull()
    }
  })

  it('после своего импорта продолжает очередь, после чужого импорта требует решения', () => {
    const backup: Pending = { operationId: 'backup', action: { type: 'import', diary: chat.diary } }
    const queue = { base, pending: [backup, second] }
    const restored = { revision: revisionStride, diary: chat.diary }
    const next = reconcile(queue, restored, true)!
    expect(ids(project(next))).toEqual(['chat-set', 'mobile-set2'])
    expect(reconcile(queue, restored, false)).toBeNull()
    expect(reconcile(queue, { ...restored, revision: revisionStride + 1 }, true)).toBeNull()
  })

  it('останавливает повторный ввод с устаревшей массой тела для противовеса', () => {
    const before = apply(base.diary, { type: 'measure', value: { at: 3, bodyKg: 80 } })
    const after = apply(before, { type: 'measure', value: { at: 5, bodyKg: 75 } })
    const action: Action = {
      ...log('assisted-set', 4),
      set: { ...log('assisted-set', 4).set, stationId: 'assisted', kg: 35, bodyKg: 80 },
    }
    const queue = { base: { revision: 11, diary: before }, pending: [{ operationId: 'assisted', action }] }
    expect(ids(project(queue))).toEqual(['assisted-set'])
    expect(reconcile(queue, { revision: 12, diary: after }, false)).toBeNull()
  })
})

describe('Остановка упражнения после дискомфорта', () => {
  const pain = { ...log('pain-set', 20).set, kg: 50, effort: 'pain' } as const
  const stopped = apply(base.diary, { type: 'log', sessionId, set: pain })

  it('запрещает новый подход даже со сниженной нагрузкой или более ранним временем', () => {
    expect(stoppedForPain(active(stopped), 'pulldown')).toBe(true)
    const lighter = { ...log('lighter', 30).set, kg: 45, reps: 8 }
    expect(() => apply(stopped, { type: 'log', sessionId, set: lighter })).toThrow(ExerciseStoppedError)
    expect(() => apply(stopped, first.action)).toThrow(ExerciseStoppedError)
    expect(ids(stopped)).toEqual([pain.id])
  })

  it('разрешает замену, но сохраняет запрет при возврате к исходной станции', () => {
    const swapped = apply(stopped, { type: 'swap', sessionId, from: 'pulldown', to: 'plate-pull' })
    expect(stoppedForPain(active(swapped), 'plate-pull')).toBe(false)
    const set = { ...log('alternative', 30).set, stationId: 'plate-pull', kg: 40 }
    const continued = apply(swapped, { type: 'log', sessionId, set })
    const returned = apply(continued, { type: 'swap', sessionId, from: 'plate-pull', to: 'pulldown' })
    expect(ids(returned)).toEqual([pain.id, set.id])
    expect(() => apply(returned, log('retry', 40))).toThrow(ExerciseStoppedError)
  })

  it('снимает запрет при удалении отметки и возвращает при её восстановлении', () => {
    const removed = apply(stopped, { type: 'remove', sessionId, setId: pain.id })
    expect(stoppedForPain(active(removed), 'pulldown')).toBe(false)
    expect(ids(apply(removed, second.action))).toEqual(['mobile-set2'])
    const restored = apply(removed, { type: 'restore', sessionId, set: pain })
    expect(restored).toEqual(stopped)
    expect(() => apply(restored, second.action)).toThrow(ExerciseStoppedError)
  })

  it('позволяет восстановить более ранний подход, сохраняя запрет на новые', () => {
    const earlier = log('earlier', 10)
    const original = apply(apply(base.diary, earlier), { type: 'log', sessionId, set: pain })
    const removed = apply(original, { type: 'remove', sessionId, setId: earlier.set.id })
    const restored = apply(removed, { type: 'restore', sessionId, set: earlier.set })
    expect(restored).toEqual(original)
    expect(() => apply(restored, second.action)).toThrow(ExerciseStoppedError)
  })

  it('читает старый дневник с подходом после дискомфорта, но запрещает продолжать и восстанавливать такой подход', () => {
    const later = log('legacy', 30).set
    const legacy = structuredClone(stopped)
    active(legacy)!.sets.push(later)
    const opened = validateDiary(legacy)
    expect(ids(opened)).toEqual([pain.id, later.id])
    expect(() => apply(opened, log('retry', 40))).toThrow(ExerciseStoppedError)
    const removed = apply(opened, { type: 'remove', sessionId, setId: later.id })
    expect(() => apply(removed, { type: 'restore', sessionId, set: later })).toThrow(ExerciseStoppedError)
  })

  it('не переносит запрет в следующую тренировку', () => {
    const finished = apply(stopped, { type: 'finish', sessionId, at: 25 })
    const next = apply(finished, { ...log('next-set', 30), sessionId: 'new' })
    expect(stoppedForPain(active(next), 'pulldown')).toBe(false)
    expect(ids(next)).toEqual(['next-set'])
    expect(next.sessions[0].sets).toEqual([pain])
  })

  it('не переносит очередь поверх отметки из чата, в том числе после подтверждения первого подхода', () => {
    expect(reconcile(local, { revision: 11, diary: stopped }, false)).toBeNull()
    const acknowledged = apply(base.diary, first.action)
    const remote = apply(acknowledged, { type: 'log', sessionId, set: pain })
    expect(reconcile(local, { revision: 12, diary: remote }, true)).toBeNull()
    expect(ids(project(local))).toEqual(['mobile-set1', 'mobile-set2'])
  })
})

describe('Целостность дневника', () => {
  it('проверяет доступность веса одинаково при записи и импорте', () => {
    for (const [stationId, kg] of [
      ['pulldown', 52.3],
      ['db-press', 11],
      ['leg-press', 30],
      ['assisted', 35],
      ['unknown', 50],
    ] as const) {
      const set = { ...log('bad', 2).set, stationId, kg }
      expect(() => apply(base.diary, { type: 'log', sessionId, set })).toThrow()
      const invalid = structuredClone(base.diary)
      invalid.sessions[0].sets.push(set)
      expect(() => validateDiary(invalid)).toThrow()
    }
  })

  it('замена сохраняет зафиксированную историю и меняет только оставшийся план', () => {
    const swapped = apply(chat.diary, { type: 'swap', sessionId, from: 'pulldown', to: 'plate-pull' })
    expect(active(swapped)?.stationIds).toEqual(['plate-pull'])
    expect(active(swapped)?.sets).toEqual(active(chat.diary)?.sets)
    expect(validateDiary(swapped)).toEqual(swapped)
    expect(() => apply(swapped, { type: 'hide', stationId: 'plate-pull', hidden: true })).toThrow()
    const set = active(swapped)!.sets[0]
    const removed = apply(swapped, { type: 'remove', sessionId, setId: set.id })
    const undo: Action = { type: 'restore', sessionId, set }
    expect(apply(removed, undo)).toEqual(swapped)
    expect(() => apply(swapped, undo)).toThrow()
    expect(() => apply(emptyDiary(), undo)).toThrow()
  })

  it('не допускает коллизии идентификаторов и невозможные временные границы', () => {
    expect(() => apply(chat.diary, log(sessionId, 30))).toThrow()
    expect(() => apply(emptyDiary(), log(sessionId, 30))).toThrow()
    const closed = apply(chat.diary, { type: 'finish', sessionId, at: 25 })
    expect(() => apply(closed, { ...log('next', 35), sessionId: 'chat-set' })).toThrow()
    expect(() => apply(chat.diary, { type: 'finish', sessionId, at: 15 })).toThrow()
    expect(() =>
      apply(base.diary, { type: 'measure', value: { at: 10, bodyKg: 80, muscleKg: 65, fatPct: 25 } }),
    ).toThrow()
  })

  it('отклоняет повторные идентификаторы, неверные замеры, чужие станции и две активные сессии', () => {
    const session = active(chat.diary)!
    const item = session.sets[0]
    for (const invalid of [
      { sessions: [{ ...session, sets: [item, item] }] },
      { sessions: [session, { ...session, id: 'other', sets: [] }] },
      { custom: [catalog[0]] },
      { hidden: ['missing'] },
      { hidden: ['plate-row', 'plate-row'] },
      { setups: { pulldown: { seat: 21 } } },
      { measurements: [{ at: 2, bodyKg: 80, muscleKg: 90 }] },
    ]) {
      expect(() => decode(JSON.stringify({ ...emptyDiary(), ...invalid }))).toThrow()
    }
  })
})

describe('Резервная копия', () => {
  it.each(['csv', 'json'] as const)(
    'восстанавливает журнал и пользовательскую станцию из %s без автоматического согласия на ИИ',
    (format) => {
      const diary = seed(1_800_000_000_000)
      diary.custom.push({ ...catalog[0], id: 'custom', name: 'Жим, "сидя"', aliases: ['жим на новом'] })
      diary.hidden.push('custom')
      diary.aiConsent = true
      const serialized = encode(diary, format)
      const decoded = decode(serialized)
      expect(decoded).toEqual(diary)
      expect(apply(emptyDiary(), { type: 'import', diary: decoded })).toEqual({ ...diary, aiConsent: false })
      expect(decode(encode(emptyDiary(), format))).toEqual(emptyDiary())
    },
  )

  it('отвергает некорректный заголовок, дубли настроек и строки без родительской сессии', () => {
    const encoded = encode(chat.diary, 'csv')
    const rows = encoded.split('\r\n')
    for (const data of [
      encoded.replace('sessionId', 'workout'),
      encoded.replace('set,session,', 'set,missing,'),
      encoded.replace(',57.5,10,', ',52.3,10,'),
      encoded.replace(',pulldown,57.5,', ',plate-pull,57.5,'),
      encoded.replace('session,session,', 'session,new,'),
      [...rows, rows[1]].join('\n'),
      [rows[0], rows[1], rows.at(-1)].join('\n'),
      '{"sessions":[]}',
    ]) {
      expect(() => decode(data)).toThrow()
    }
  })
})
