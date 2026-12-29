import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chat, type ChatReply } from '../server/chat.ts'
import { Journal } from '../server/store.ts'
import { resolveVoice, voiceReply } from '../server/voice.ts'
import { spokenCommand } from '../server/voice-parse.ts'
import { active, restDeadline, type Action } from '../src/state.ts'

const user = 17
let db: Journal
beforeEach(() => {
  vi.useFakeTimers()
  db = new Journal(':memory:')
})
afterEach(() => {
  vi.useRealTimers()
  db.close()
})
const read = () => db.read(user)
const session = () => active(read().diary)!
const voice = (text: string) => voiceReply(db, user, read().revision, text)
const buttons = (reply: ChatReply) => reply.rows?.flat() ?? []
const labels = (reply: ChatReply) => buttons(reply).map((b) => b.text)
function tap(reply: ChatReply, name: string, who = user) {
  const callback = buttons(reply).find((b) => b.text === name)?.callback
  if (!callback) throw new Error(name + ' in ' + labels(reply))
  expect(Buffer.byteLength(callback)).toBeLessThanOrEqual(64)
  return chat(db, who, { callback })
}
function commit(action: Action) {
  const { revision } = read()
  expect(db.commit(user, { action, revision, operationId: 'op-' + revision }).status).toBe(200)
}
function save(text = 'Верхний блок 50 на 10') {
  vi.advanceTimersByTime(100)
  return tap(voice(text), 'Записать')
}

it('повторяет только подтверждённый подход, сохраняет точный вес, разминку и усилие', async () => {
  save('Верхний блок 52,35 кг на 10, разминка, запас два')
  voice('Жим от груди 30 на 12')
  const before = read()
  const model = vi.fn()
  const copy = await resolveVoice(db, user, before.revision, 'Ещё один такой же.', model)
  expect(model).not.toHaveBeenCalled()
  expect(copy.text).toContain('Тяга верхнего блока')
  expect(copy.text).toContain('52.35 кг × 10')
  expect(copy.text).toContain('Разминка')
  expect(copy.text).toContain('Усилие · Запас 2+')
  expect(tap(copy, 'Записать', 42).notice).toBeTruthy()
  expect(read()).toEqual(before)
  tap(copy, 'Записать')
  expect(tap(copy, 'Записать').notice).toBeTruthy()
  const sets = session().sets
  expect(sets).toHaveLength(2)
  expect(sets[1].id).not.toEqual(sets[0].id)
  expect(sets[1]).toMatchObject({ stationId: 'pulldown', kg: 52.35, manualWeight: true, effort: 'easy', warmup: true })
})

it('принимает начальное «и» у команды повтора и оставляет запись на подтверждение', async () => {
  save()
  const before = read()
  const model = vi.fn()
  const copy = await resolveVoice(db, user, before.revision, 'И ещё один такой же.', model)
  expect(copy.text).toContain('50 кг × 10')
  expect(model).not.toHaveBeenCalled()
  expect(read()).toEqual(before)
  tap(copy, 'Записать')
  expect(session().sets).toHaveLength(2)
})

it('для изменения веса берёт последний сохранённый вес, без округления к соседней плите', () => {
  save('Верхний блок 52,35 кг на десять, разминка')
  const before = read()
  const draft = voice('Добавь пять килограмм')
  expect(draft.text).toContain('57.35 кг × 10')
  expect(draft.text).toContain('Вес указан вручную')
  expect(read()).toEqual(before)
  tap(tap(draft, '−1'), 'Записать')
  expect(session().sets[1]).toMatchObject({ kg: 57.35, reps: 9 })
  expect(session().sets[1].warmup).toBeFalsy()
  save('Уменьши вес на два с половиной килограмма')
  expect(session().sets[2]).toMatchObject({ kg: 54.85, reps: 9 })
  for (const text of ['Убавь 54,85 кг', 'минус 56 килограммов', 'Добавь 1500 кг'])
    expect(labels(voice(text))).not.toContain('Записать')
})

it('при новом весе сверяет шкалу и не подменяет вес старой записи при исправлении', () => {
  save()
  commit({ type: 'stackProfile', stationId: 'pulldown', profile: { kind: 'labels', labels: [9, 18, 27] } })
  expect(voice('Повтори последний подход').text).toContain('Шкала изменилась')
  const edit = voice('Исправь вес последнего подхода на 45 кг')
  expect(edit.text).toContain('45 кг × 10')
  tap(edit, 'Сохранить изменения')
  expect(session().sets[0]).toMatchObject({ kg: 45, reps: 10 })
  expect(session().sets[0].manualWeight).toBeFalsy()
})

it('различает почти отказ, отказ и дискомфорт, повтор и изменение веса заблокированы после боли', () => {
  save()
  const draft = voice('Сделал восемь, почти до отказа')
  expect(draft.text).toContain('50 кг × 8')
  expect(draft.text).toContain('Усилие · Рабочий')
  tap(draft, 'Записать')
  save('Я выполнила семь повторений, в отказ')
  expect(session().sets.at(-1)).toMatchObject({ reps: 7, effort: 'failure' })
  save('Сделал шесть, почувствовал дискомфорт')
  expect(session().sets.at(-1)).toMatchObject({ reps: 6, effort: 'pain' })
  for (const text of ['Ещё один такой же', 'И ещё один такой же', 'Добавь пять кг', 'Сделал десять повторений']) {
    const stopped = voice(text)
    expect(stopped.text).toContain('остановлено')
    expect(labels(stopped)).not.toContain('Записать')
  }
  expect(labels(voice('Исправь последний подход на шесть, рабочий'))).not.toContain('Сохранить изменения')
  tap(voice('Последний подход был на десять, исправь'), 'Сохранить изменения')
  expect(session().sets.at(-1)).toMatchObject({ reps: 10, effort: 'pain' })
})

it('исправление сохраняет остальные значения и не добавляет новый подход', () => {
  save('Верхний блок 50 на восемь, разминка, с запасом')
  const before = session().sets[0]
  const correction = voice('Последний подход был на десять, исправь')
  expect(correction.text).toContain('50 кг × 10')
  expect(labels(correction)).not.toContain('Записать')
  expect(session().sets).toEqual([before])
  tap(correction, 'Сохранить изменения')
  expect(session().sets).toEqual([{ ...before, reps: 10 }])
  const pending = voice('Исправь последний подход на одиннадцать')
  save('Жим от груди 45 на 12')
  expect(tap(pending, 'Сохранить изменения').notice).toBeTruthy()
  expect(session().sets.at(-1)).toMatchObject({ stationId: 'chest-press', reps: 12 })
})

it('переходит к следующему незавершённому упражнению без записи, пропускает остановленные', () => {
  const exercises = ['pulldown', 'chest-press', 'lying-curl'].map((stationId) => ({
    stationId,
    sets: 1,
    minReps: 8,
    maxReps: 12,
    rest: 90,
  }))
  commit({ type: 'saveProgram', program: { id: 'plan', name: 'Зал', exercises } })
  commit({ type: 'startProgram', programId: 'plan', sessionId: 'test', at: Date.now() })
  expect(voice('Следующее упражнение').text).toContain('Тяга верхнего блока')
  save('Жим от груди 30 на 10, разминка, дискомфорт')
  save()
  const before = read()
  const next = voice('Следующее упражнение')
  expect(next.text).toContain('Сгибание ног лёжа')
  expect(read()).toEqual(before)
  tap(next, 'Записать')
  expect(session().sets.at(-1)?.stationId).toBe('lying-curl')
  expect(voice('Дальше по плану').text).toContain('нет другого')
})

it.each([
  ['Поставь отдых две минуты', 120],
  ['Поставь таймер на полторы минуты', 90],
  ['Отдых 1мин 15сек', 75],
  ['Отдых 45 секунд', 45],
  ['Запусти таймер на минуту', 60],
  ['Таймер на две минуты и тридцать секунд', 150],
] as const)('ставит таймер один раз от нажатия и переносит уведомление · %s', (text, seconds) => {
  commit({ type: 'restNotifications', value: true })
  save()
  const before = read()
  const draft = voice(text)
  expect(read()).toEqual(before)
  vi.advanceTimersByTime(2000)
  tap(draft, 'Запустить таймер')
  expect(tap(draft, 'Запустить таймер').notice).toBeTruthy()
  const deadline = Date.now() + seconds * 1000
  expect(restDeadline(read().diary)).toBe(deadline)
  expect(db.takeRestNotifications(deadline - 1)).toEqual([])
  expect(db.takeRestNotifications(deadline)).toEqual([user])
  expect(db.takeRestNotifications(deadline + 1)).toEqual([])
})

it('не перезапускает истёкший, отменённый или устаревший таймер', () => {
  save()
  const draft = () => voice('Отдых на две минуты')
  const before = read()
  const cancelled = draft()
  tap(cancelled, 'Отмена')
  expect(tap(cancelled, 'Запустить таймер').notice).toBeTruthy()
  expect(read()).toEqual(before)
  const old = draft()
  save()
  expect(tap(old, 'Запустить таймер').notice).toBeTruthy()
  const late = draft()
  vi.advanceTimersByTime(600000)
  expect(tap(late, 'Запустить таймер').text).toContain('уже завершён')
  expect(labels(draft())).not.toContain('Запустить таймер')
})

it('не использует старую тренировку и отбрасывает устаревшую расшифровку', () => {
  save()
  const before = read()
  commit({ type: 'finish', sessionId: session().id, at: Date.now() })
  expect(voiceReply(db, user, before.revision, 'Ещё один такой же').text).toContain('изменилась')
  for (const text of ['Повтори подход', 'Сделал 8', 'Добавь 5 кг', 'Исправь последний на 10', 'Отдых 60 сек']) {
    const actions = labels(voice(text))
    for (const action of ['Записать', 'Сохранить изменения', 'Запустить таймер']) expect(actions).not.toContain(action)
  }
  expect(active(read().diary)).toBeUndefined()
})

it('не принимает неоднозначные, неполные или отрицательные команды и не отправляет их модели', async () => {
  save()
  const before = read()
  const model = vi.fn()
  for (const text of [
    'Не добавь пять кг',
    'Добавь пять',
    'Добавь 0 кг',
    'Убавь -5 килограммов',
    'Добавь пять или десять килограммов',
    'Добавь пять кг и запиши',
    'Плюс три килограмма без боли',
    'Сделал 101 повтор',
    'Сделал семь, нет, восемь',
    'Не повтори подход',
    'И не ещё один такой же',
    'И ещё один такой же и запиши',
    'И ещё один такой же, нет',
    'Повтори подход и ещё один такой же',
    'Исправь последний подход вес 50',
    'Исправь последний на 10 или 12',
    'Последний на 10, без дискомфорта',
    'Отдых ноль секунд',
    'Таймер на 11 минут',
    'Таймер на 20',
    'Поставь отдых на 1 минуту 70 секунд',
    'Поставь таймер и заверши тренировку',
    'Следующее упражнение и запиши',
    '/start',
    '/ai ещё один такой же',
  ]) {
    const result = await resolveVoice(db, user, before.revision, text, model)
    expect(labels(result), text).toEqual(['Выбрать упражнение'])
  }
  expect(read()).toEqual(before)
  expect(model).not.toHaveBeenCalled()
  expect(spokenCommand('Добавь тягу верхнего блока 50 кг на 10')).toBeNull()
})
