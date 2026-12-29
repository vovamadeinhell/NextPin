import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { InvalidOperation, Journal } from '../server/store.ts'
import { notifyRest } from '../server/telegram.ts'
import { restDeadline, type Action } from '../src/state.ts'

const now = 1_800_000_000_000
const sessionId = 'session'
const user = 17
const optIn = { type: 'restNotifications', value: true } as const
const set = { id: 'one', kg: 50, reps: 10, stationId: 'pulldown', effort: 'work', at: now, bodyKg: 0 } as const
const log = { type: 'log', sessionId, set } as const
const adjust = (until: number) => ({ type: 'adjustRest', sessionId, setId: set.id, until }) as const

let db: Journal
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(now)
  db = new Journal(':memory:')
})
afterEach(() => {
  db.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function commit(action: Action, id = user, journal = db) {
  const revision = journal.read(id).revision
  const input = { revision, action, operationId: 'op-' + revision }
  expect(journal.commit(id, input).status).toBe(200)
  return input
}

function schedule(id = user, journal = db) {
  commit(optIn, id, journal)
  commit(log, id, journal)
  return restDeadline(journal.read(id).diary)
}

it('планирует уведомления только для подходов, записанных после явного согласия', () => {
  commit(log)
  commit(optIn)
  commit(adjust(now + 20_000))
  expect(db.takeRestNotifications(now + 20_000)).toEqual([])
  const deadline = schedule(42)
  expect(db.takeRestNotifications(deadline - 1)).toEqual([])
  expect(db.takeRestNotifications(deadline)).toEqual([42])
  expect(db.takeRestNotifications(deadline)).toEqual([])
})

it('заменяет срок после нового подхода и корректирует только ещё ожидающий таймер', () => {
  const first = schedule()
  const latest = commit({ ...log, set: { ...set, id: 'two', at: now + 5000 } })
  expect(db.takeRestNotifications(first)).toEqual([])
  commit({ ...adjust(first + 15_000), setId: 'two' })
  commit({ type: 'remove', sessionId, setId: set.id })
  expect(db.takeRestNotifications(first + 5000)).toEqual([])
  expect(db.takeRestNotifications(first + 15_000)).toEqual([user])
  expect(db.commit(user, latest).status).toBe(200)
  commit({ ...adjust(first + 20_000), setId: 'two' })
  commit({ type: 'measure', value: { at: now, bodyKg: 80 } })
  expect(db.takeRestNotifications(first + 20_000)).toEqual([])
})

const cancellations: Action[] = [
  { type: 'finish', sessionId, at: now + 1000 },
  { type: 'remove', sessionId, setId: set.id },
  { type: 'swap', sessionId, from: set.stationId, to: 'chest-press' },
  { type: 'restNotifications', value: false },
  adjust(0),
  { type: 'editSet', sessionId, setId: set.id, kg: 50, reps: 10, effort: 'pain' },
  { ...log, set: { ...set, id: 'pain', at: now + 1000, effort: 'pain', warmup: true } },
]
it.each(cancellations)('снимает уведомление при $type', (action) => {
  const deadline = schedule()
  commit(action)
  commit(optIn)
  expect(db.takeRestNotifications(deadline + 1000)).toEqual([])
})

it('после удаления последнего подхода не возвращает старый таймер даже при восстановлении', () => {
  const deadline = schedule()
  const next = { ...set, id: 'second', at: now + 5000 }
  commit({ ...log, set: next })
  commit({ type: 'remove', sessionId, setId: next.id })
  commit({ type: 'restore', sessionId, set: next })
  expect(db.takeRestNotifications(deadline + 5000)).toEqual([])
})

it('удаляет задачи при импорте и удалении профиля, сохраняя задачи других пользователей', () => {
  const deadline = schedule()
  schedule(18)
  schedule(19)
  commit({ type: 'import', diary: db.read(user).diary })
  expect(db.read(user).diary.restNotifications).toBeFalsy()
  expect(db.deleteProfile(18, db.read(18).revision)).toBeNull()
  expect(db.takeRestNotifications(deadline)).toEqual([19])
})

it('отклонённая операция и конфликт ревизий не отменяют уведомление', () => {
  const deadline = schedule()
  const revision = db.read(user).revision
  const input = { revision, action: { ...adjust(0), setId: 'other' }, operationId: 'skip' }
  expect(() => db.commit(user, input)).toThrow(InvalidOperation)
  expect(db.commit(user, { ...input, revision: revision - 1, action: adjust(0) }).status).toBe(409)
  expect(db.takeRestNotifications(deadline)).toEqual([user])
})

it('переживает перезапуск и выдаёт задачу только одному из двух обработчиков', () => {
  const folder = mkdtempSync(join(tmpdir(), 'nextpin-rest-'))
  const file = join(folder, 'db.sqlite')
  try {
    const initial = new Journal(file)
    const deadline = schedule(user, initial)
    initial.close()
    const first = new Journal(file)
    const second = new Journal(file)
    try {
      expect(first.takeRestNotifications(deadline + 1000)).toEqual([user])
      expect(second.takeRestNotifications(deadline + 1000)).toEqual([])
    } finally {
      first.close()
      second.close()
    }
  } finally {
    rmSync(folder, { force: true, recursive: true })
  }
})

it('пропускает старые уведомления и уже истёкший отдых при синхронизации', () => {
  const deadline = schedule()
  commit(optIn, 18)
  commit({ ...log, set: { ...set, at: now - (deadline - now) - 1 } }, 18)
  expect(db.takeRestNotifications(now)).toEqual([])
  expect(db.takeRestNotifications(deadline + 30_001)).toEqual([])
})

it('отправляет только короткое личное сообщение, не повторяя запрос после ошибки Telegram', async () => {
  const deadline = schedule()
  schedule(18)
  vi.spyOn(Date, 'now').mockReturnValue(deadline)
  const stop = new AbortController()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const requests = vi.fn<typeof fetch>(async (_, init) => {
    if (JSON.parse(String(init?.body)).chat_id === user) throw new Error('Lost response')
    return Response.json({ ok: true, result: true })
  })
  vi.stubGlobal('fetch', requests)
  setImmediate(() => stop.abort())
  await notifyRest(db, { token: '123:test', url: 'https://example.invalid/' }, stop.signal)
  expect(warn).toHaveBeenCalledOnce()
  expect(
    requests.mock.calls.map(([url, init]) => {
      expect(String(url)).toMatch(/\/sendMessage$/)
      return JSON.parse(String(init?.body))
    }),
  ).toEqual(
    expect.arrayContaining([
      { chat_id: user, text: 'Отдых завершён' },
      { chat_id: 18, text: 'Отдых завершён' },
    ]),
  )
  expect(requests).toHaveBeenCalledTimes(2)
  expect(db.takeRestNotifications()).toEqual([])
})
