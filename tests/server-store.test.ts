import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Journal, InvalidOperation } from '../server/store.ts'
import { chat } from '../server/chat.ts'
import { parseUpdate } from '../server/telegram.ts'
import { active, emptyDiary } from '../src/state.ts'
import { revisionStride } from '../src/queue.ts'

let db: Journal
beforeEach(() => {
  db = new Journal(':memory:')
})
afterEach(() => db.close())

const log = (revision: number, operationId = 'op') => ({
  revision,
  operationId,
  action: {
    type: 'log',
    sessionId: 'workout',
    set: {
      id: 'set-' + operationId,
      kg: 57.5,
      reps: 10,
      stationId: 'pulldown',
      effort: 'work',
      bodyKg: 0,
      at: Date.now(),
    },
  },
})

describe('SQLite journal', () => {
  it('скрывает лишние старые настройки в черновике, сохраняя данные и явный ввод', () => {
    const draft = chat(db, 7, { text: 'мост 50х10 сиденье 3' })
    expect(draft.text).toContain('Сиденье 3')
    chat(db, 7, { callback: draft.buttons![0].callback })
    const next = chat(db, 7, { text: 'мост 50х10' })
    expect(next.text).not.toContain('Сиденье')
    chat(db, 7, { callback: next.buttons![0].callback })
    expect(db.read(7).diary.setups.bridge).toEqual({ seat: 3 })
  })

  it('deduplicates lost acknowledgements, returns latest revision and refuses changed payloads', () => {
    const input = log(db.read(1).revision)
    const written = db.commit(1, input)
    expect(written.status).toBe(200)
    const later = db.commit(1, log(written.snapshot.revision, 'next'))
    expect(db.commit(1, input)).toEqual(later)
    expect(active(db.read(1).diary)?.sets).toHaveLength(2)
    input.action.set.kg = 60
    expect(() => db.commit(1, input)).toThrow(InvalidOperation)
  })
  it('rejects stale writes and permits a safe retry without losing a chat update', () => {
    const { revision } = db.read(7)
    const draft = chat(db, 7, { text: 'верхний блок 57.5х10 рабочий сиденье 4' })
    const callback = draft.buttons![0].callback
    expect(chat(db, 7, { callback }).text).toContain('Записано')
    expect(chat(db, 7, { callback }).text).toContain('устарел')
    const conflict = db.commit(7, log(revision))
    expect(conflict.status).toBe(409)
    const { snapshot } = conflict
    expect(snapshot.diary.setups.pulldown.seat).toBe(4)
    const retry = log(snapshot.revision)
    retry.action.sessionId = active(snapshot.diary)!.id
    expect(db.commit(7, retry).status).toBe(200)
    expect(active(db.read(7).diary)?.sets).toHaveLength(2)
  })
  it('isolates identical operation IDs across accounts and wipes the deleted profile', () => {
    const old = db.read(8)
    expect(old.diary).toEqual(emptyDiary())
    expect(old.revision % revisionStride).toBe(0)
    const first = db.commit(8, log(old.revision))
    expect(db.read(9).diary).toEqual(emptyDiary())
    const second = db.commit(9, log(db.read(9).revision))
    expect(second.status).toBe(200)
    expect(db.deleteProfile(8, old.revision)).toEqual(first.snapshot)
    const draft = db.createDraft(8, first.snapshot.revision, 'test')
    expect(db.deleteProfile(8, first.snapshot.revision)).toBeNull()
    expect(db.getDraft(8, draft, first.snapshot.revision)).toBeNull()
    expect(db.read(8).diary).toEqual(emptyDiary())
    expect(db.commit(8, log(old.revision)).status).toBe(409)
    expect(db.commit(8, log(db.read(8).revision)).status).toBe(200)
    expect(db.read(9)).toEqual(second.snapshot)
  })
  it('rolls back invalid loads without consuming the operation ID and resets consent on import', () => {
    const { revision } = db.read(1)
    const invalid = log(revision)
    invalid.action.set.kg = 52.3
    expect(() => db.commit(1, invalid)).toThrow(InvalidOperation)
    expect(db.read(1).revision).toBe(revision)
    const result = db.commit(1, {
      operationId: invalid.operationId,
      revision,
      action: { type: 'import', diary: { ...emptyDiary(), aiConsent: true } },
    })
    expect(result.snapshot.diary.aiConsent).toBe(false)
    expect(result.snapshot.revision).toBe(revision + revisionStride)
    expect(db.unchanged(1, revision)).toBe(false)
    expect(db.unchanged(1, result.snapshot.revision)).toBe(true)
  })
})

describe('Bot callbacks', () => {
  it('binds a draft to the owner, offers a calculated swap and saves only on explicit confirmation', () => {
    const draft = chat(db, 17, { text: 'жим ногами 180 на 12 запас 2' })
    const callback = draft.buttons![1].callback
    expect(chat(db, 99, { callback }).buttons).toBeUndefined()
    const options = chat(db, 17, { callback })
    const other = chat(db, 17, { callback: options.buttons![1].callback })
    expect(other.text).toContain('Пристрелочный')
    expect(db.read(17).diary.sessions).toHaveLength(0)
    expect(other.buttons![0].callback.length).toBeLessThanOrEqual(64)
    expect(chat(db, 17, { callback: other.buttons![0].callback }).text).toContain('Записано')
    const saved = active(db.read(17).diary)!.sets[0]
    expect(saved.stationId).not.toBe('leg-press')
    expect(saved.reps).toBe(12)
    expect(db.read(99).diary.sessions).toHaveLength(0)
  })
  it('accepts private messages only for the authenticated sender', () => {
    const from = { id: 42, is_bot: false }
    const message = { text: '/help', from, chat: { type: 'private', id: 42 } }
    expect(parseUpdate({ update_id: 0, message })?.user).toBe(42)
    for (const chat of [
      { type: 'group', id: 42 },
      { type: 'private', id: 41 },
    ]) {
      expect(parseUpdate({ update_id: 1, message: { ...message, chat } })).toBeNull()
      expect(parseUpdate({ update_id: 2, callback_query: { id: 'x', from, data: 'x', message: { chat } } })).toBeNull()
    }
  })
})
