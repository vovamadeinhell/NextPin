import { expect, it } from 'vitest'
import { Journal, InvalidOperation } from '../server/store.ts'
import { decode, encode } from '../src/backup.ts'
import { actionSchema, apply, emptyDiary, validateDiary } from '../src/state.ts'

it('сохраняет выбранный режим независимо от согласия на анализ и настроек отдыха', () => {
  const initial = emptyDiary()
  const local = apply(initial, { type: 'aiModel', value: 'qwen' })
  expect(initial.aiModel).toBeUndefined()
  expect(local).toEqual({ ...initial, aiModel: 'qwen' })
  const allowed = apply(local, { type: 'consent', value: true })
  const cloud = apply(allowed, { type: 'aiModel', value: 'gigachat' })
  expect(cloud.aiConsent).toBe(true)
  const revoked = apply(cloud, { type: 'consent', value: false })
  expect(revoked).toMatchObject({ aiModel: 'gigachat', aiConsent: false })
  const restored = apply(revoked, { type: 'aiModel', value: 'auto' })
  expect(apply(restored, { type: 'restNotifications', value: true })).toMatchObject({
    aiModel: 'auto',
    aiConsent: false,
    restNotifications: true,
  })
})

it.each(['json', 'csv'] as const)(
  'переносит выбор через %s, принимает старую копию и сбрасывает согласие при импорте',
  (format) => {
    const old = emptyDiary()
    expect(decode(encode(old, format))).toEqual(old)
    for (const aiModel of ['auto', 'gigachat', 'qwen'] as const) {
      const saved = { ...old, aiConsent: true, aiModel }
      const decoded = decode(encode(saved, format))
      expect(decoded).toEqual(saved)
      expect(apply(old, { type: 'import', diary: decoded })).toEqual({ ...saved, aiConsent: false })
    }
  },
)

it('проверяет режим при записи и хранит его отдельно для каждого профиля', () => {
  const db = new Journal(':memory:')
  try {
    const before = db.read(7)
    const operation = { revision: before.revision, operationId: 'preference' }
    const invalid = { type: 'aiModel', value: 'unknown' }
    expect(actionSchema.safeParse(invalid).success).toBe(false)
    expect(() => validateDiary({ ...before.diary, aiModel: invalid.value })).toThrow()
    expect(() => db.commit(7, { ...operation, action: invalid })).toThrow(InvalidOperation)
    expect(db.read(7)).toEqual(before)
    db.commit(7, { ...operation, action: { type: 'aiModel', value: 'qwen' } })
    expect(db.read(7).diary).toMatchObject({ aiModel: 'qwen', aiConsent: false })
    expect(db.read(8).diary.aiModel).toBeUndefined()
  } finally {
    db.close()
  }
})
