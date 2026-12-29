import { createHmac } from 'node:crypto'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assistant } from '../server/assistant.ts'
import { createHttpServer } from '../server/http.ts'
import { InvalidOperation, Journal, nextMonday } from '../server/store.ts'
import { notifyWeekly } from '../server/telegram.ts'
import { emptyDiary, type Action } from '../src/state.ts'

const day = 86_400_000
const monday = Date.UTC(2026, 11, 28, 6)
const sunday = monday - day
const token = '123:offline-test'
const optIn = { type: 'weeklyReport', value: true } as const
let db: Journal

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(sunday)
  db = new Journal(':memory:')
})
afterEach(() => {
  db.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function commit(action: Action, user = 1, journal = db) {
  const revision = journal.read(user).revision
  const op = { revision, operationId: 'test-' + revision, action }
  expect(journal.commit(user, op).status).toBe(200)
  return op
}

function finish(user = 1, sessionId = 'workout', journal = db) {
  const set = {
    id: 'set-' + sessionId,
    stationId: 'pulldown',
    kg: 50,
    reps: 10,
    effort: 'work' as const,
    bodyKg: 0,
    at: Date.now() - 1000,
  }
  commit({ type: 'log', sessionId, set }, user, journal)
  return commit({ type: 'finish', sessionId, at: Date.now() }, user, journal)
}

describe('Автокопии дневника', () => {
  it('сохраняет результат завершения и версию до удаления или импорта, не повторяя операции', () => {
    const done = finish()
    const full = db.read(1).diary
    expect(db.commit(1, done).status).toBe(200)
    expect(db.copies(1)).toHaveLength(1)
    const deletion = commit({ type: 'deleteSession', sessionId: 'workout', endedAt: sunday })
    expect(db.read(1).diary.sessions).toHaveLength(0)
    expect(db.commit(1, deletion).status).toBe(200)
    const before = db.read(1).diary
    commit({ type: 'import', diary: full })
    const copies = db.copies(1)
    expect(copies.map((c) => c.kind)).toEqual(['import', 'deleteSession', 'finish'])
    expect(db.copy(1, Number(copies[0].id))).toEqual(before)
    for (const item of copies.slice(1)) expect(db.copy(1, Number(item.id))).toEqual(full)
    expect(db.read(1).diary).toEqual(full)
  })

  it('обновляет копию после второго занятия за сутки и не переиспользует ссылку из открытого списка', () => {
    finish()
    const initial = Number(db.copies(1)[0].id)
    vi.mocked(Date.now).mockReturnValue(sunday + 3600000)
    finish(1, 'second')
    const copies = db.copies(1)
    expect(copies).toHaveLength(1)
    expect(copies[0].created).toBe(sunday + 3600000)
    expect(db.copy(1, initial)).toBeUndefined()
    expect(db.copy(1, Number(copies[0].id))?.sessions).toHaveLength(2)
    commit({
      type: 'start',
      session: { id: 'empty', stationIds: ['pulldown'], startedAt: Date.now(), name: 'Пустая', sets: [] },
    })
    commit({ type: 'finish', sessionId: 'empty', at: Date.now() })
    expect(db.copies(1)).toEqual(copies)
  })

  it('делает дневную копию до первого изменения, хранит семь последних и удаляет вместе с профилем', () => {
    finish(2)
    const other = db.copies(2)
    commit({ type: 'measure', value: { at: sunday, bodyKg: 70 } })
    expect(db.copies(1)).toHaveLength(0)
    for (let i = 1; i <= 9; i++) {
      vi.mocked(Date.now).mockReturnValue(sunday + i * day)
      const before = db.read(1).diary
      commit({ type: 'measure', value: { at: Date.now(), bodyKg: 70 + i } })
      commit({ type: 'monthGoal', month: '2027-01', value: i })
      const latest = db.copies(1)[0]
      expect(latest).toMatchObject({ kind: 'daily', created: Date.now() })
      expect(db.copy(1, Number(latest.id))).toEqual(before)
    }
    const copies = db.copies(1)
    expect(copies.map((c) => c.created)).toEqual(Array.from({ length: 7 }, (_, i) => sunday + (9 - i) * day))
    expect(db.copy(2, Number(copies[0].id))).toBeUndefined()
    const { revision } = db.read(1)
    expect(db.deleteProfile(1, revision - 1)).toBeTruthy()
    expect(db.copies(1)).toEqual(copies)
    expect(db.deleteProfile(1, revision)).toBeNull()
    expect(db.copies(1)).toEqual([])
    expect(db.copy(1, Number(copies[0].id))).toBeUndefined()
    expect(db.copies(2)).toEqual(other)
  })

  it('отклонённое удаление или конфликт ревизий не меняют копии', () => {
    finish()
    const before = db.copies(1)
    const revision = db.read(1).revision
    const op = {
      revision,
      operationId: 'stale',
      action: { type: 'deleteSession', sessionId: 'missing', endedAt: sunday },
    }
    expect(() => db.commit(1, op)).toThrow(InvalidOperation)
    expect(
      db.commit(1, { ...op, revision: revision - 1, action: { type: 'import', diary: emptyDiary() } }).status,
    ).toBe(409)
    expect(db.copies(1)).toEqual(before)
  })

  it('API возвращает только свои метаданные и снимки после авторизации', async () => {
    finish()
    const id = Number(db.copies(1)[0].id)
    const server = createHttpServer(db, { mode: 'telegram', token }, assistant())
    // Exercise the real HTTP listener with in-process messages. No socket is connected.
    async function request(query: string, user?: number) {
      const req = new IncomingMessage(new Socket())
      req.url = '/api/backups' + query
      req.method = 'GET'
      if (user) {
        const fields = new URLSearchParams({ auth_date: String(Date.now() / 1000), user: JSON.stringify({ id: user }) })
        const key = createHmac('sha256', 'WebAppData').update(token).digest()
        const signature = Array.from(fields, ([k, v]) => k + '=' + v).join('\n')
        fields.set('hash', createHmac('sha256', key).update(signature).digest('hex'))
        req.headers.authorization = 'tma ' + fields
      }
      const response = new ServerResponse(req)
      const end = vi.spyOn(response, 'end').mockImplementation(() => response)
      await server.listeners('request')[0](req, response)
      req.socket.destroy()
      expect(response.getHeader('cache-control')).toBe('no-store')
      return { status: response.statusCode, data: JSON.parse(String(end.mock.calls[0][0])) }
    }
    expect((await request('')).status).toBe(401)
    expect((await request('?id=' + id)).status).toBe(401)
    expect(await request('', 1)).toEqual({ status: 200, data: [{ id, kind: 'finish', created: sunday }] })
    expect(await request('?id=' + id, 1)).toEqual({ status: 200, data: db.read(1).diary })
    expect(await request('', 2)).toEqual({ status: 200, data: [] })
    expect((await request('?id=' + id, 2)).status).toBe(404)
    for (const bad of ['', '0', '-1', '1.5', 'xyz', '9007199254740992'])
      expect((await request('?id=' + bad, 1)).status).toBe(400)
  })
})

describe('Еженедельные отчёты', () => {
  it('выбирает ближайший будущий понедельник в 09:00 мск, включая смену года', () => {
    expect(nextMonday(sunday)).toBe(monday)
    expect(nextMonday(monday - 1)).toBe(monday)
    expect(nextMonday(monday)).toBe(Date.UTC(2027, 0, 4, 6))
    expect(nextMonday(monday + 1)).toBe(monday + 7 * day)
    expect(nextMonday(monday + 4 * day)).toBe(monday + 7 * day)
  })

  it('учитывает только явную подписку и снимает её при отказе, импорте или удалении', () => {
    finish(1)
    for (const user of [2, 3, 4, 5]) commit(optIn, user)
    commit({ type: 'weeklyReport', value: false }, 2)
    commit({ type: 'import', diary: db.read(3).diary }, 3)
    expect(db.read(3).diary.weeklyReport).toBeFalsy()
    db.deleteProfile(4, db.read(4).revision)
    expect(db.takeWeekly(monday - 1)).toEqual([])
    expect(db.takeWeekly(monday)).toEqual([{ user: 5, at: monday }])
    expect(db.takeWeekly(monday)).toEqual([])
    expect(db.takeWeekly(monday + 7 * day)).toEqual([{ user: 5, at: monday + 7 * day }])
  })

  it('проверяет подписку повторно при отправке уже выбранной задачи', () => {
    commit(optIn, 1)
    commit(optIn, 2)
    expect(db.takeWeekly(monday)).toHaveLength(2)
    expect(db.weeklyDiary(1)).toEqual(db.read(1).diary)
    commit({ type: 'weeklyReport', value: false }, 1)
    db.deleteProfile(2, db.read(2).revision)
    expect(db.weeklyDiary(1)).toBeUndefined()
    expect(db.weeklyDiary(2)).toBeUndefined()
    expect(db.takeWeekly(monday + 7 * day)).toEqual([])
  })

  it('пропускает просроченный отчёт, ограничивает выборку и выдаёт каждую задачу один раз', () => {
    for (let id = 1; id <= 12; id++) commit(optIn, id)
    expect(db.takeWeekly(monday + day)).toEqual([])
    expect(db.takeWeekly(monday + day)).toEqual([])
    const next = monday + 7 * day
    const batch = db.takeWeekly(next + day - 1)
    expect(batch).toHaveLength(10)
    const rest = db.takeWeekly(next + day - 1)
    expect([...batch, ...rest].map((r) => r.user).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1),
    )
    expect([...batch, ...rest].every((r) => r.at === next)).toBe(true)
    expect(db.takeWeekly(next + day - 1)).toEqual([])
  })

  it('переживает перезапуск и выдаёт задачу только одному обработчику', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nextpin-weekly-'))
    const path = join(dir, 'test.sqlite')
    try {
      const initial = new Journal(path)
      try {
        commit(optIn, 1, initial)
        finish(1, 'session', initial)
      } finally {
        initial.close()
      }
      const first = new Journal(path)
      const second = new Journal(path)
      try {
        expect(first.takeWeekly(monday)).toEqual([{ user: 1, at: monday }])
        expect(second.takeWeekly(monday)).toEqual([])
        expect(second.copy(1, Number(first.copies(1)[0].id))).toEqual(first.read(1).diary)
      } finally {
        first.close()
        second.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('отправляет в личный чат данные на границе недели, пропускает неподписанных и не повторяет сбой', async () => {
    for (const id of [1, 2]) commit(optIn, id)
    finish(1)
    finish(3)
    vi.mocked(Date.now).mockReturnValue(monday + 60000)
    finish(1, 'after')
    const stop = new AbortController()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const requests = vi.fn<typeof fetch>(async (_, init) => {
      if (JSON.parse(String(init?.body)).chat_id === 1) throw new Error('Не включать в журнал')
      return Response.json({ ok: true, result: true })
    })
    vi.stubGlobal('fetch', requests)
    setImmediate(() => stop.abort())
    await notifyWeekly(db, { token, url: 'https://example.invalid/' }, stop.signal)
    expect(warn).toHaveBeenCalledOnce()
    expect(JSON.stringify(warn.mock.calls)).not.toContain('Не включать')
    expect(requests).toHaveBeenCalledTimes(2)
    const sent = requests.mock.calls.map(([url, init]) => {
      expect(String(url)).toMatch(/\/sendMessage$/)
      return JSON.parse(String(init?.body))
    })
    const first = sent.find((x) => x.chat_id === 1)
    expect(first.text).toContain('Тренировок · 1')
    expect(first.text).toContain('500 кг')
    expect(first.text).toContain('Широчайшие')
    expect(sent.find((x) => x.chat_id === 2).text).toContain('Тренировок · 0')
    expect(db.takeWeekly()).toEqual([])
  })
})
