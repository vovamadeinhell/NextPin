import { afterEach, beforeEach, expect, it } from 'vitest'
import { chat, type ChatReply } from '../server/chat.ts'
import { Journal } from '../server/store.ts'
import { active } from '../src/state.ts'

let db: Journal
beforeEach(() => {
  db = new Journal(':memory:')
})
afterEach(() => db.close())

const read = () => db.read(7)
const current = () => active(read().diary)
const send = (text = '/status') => chat(db, 7, { text })
const buttons = (reply: ChatReply) => reply.rows?.flat() ?? reply.buttons ?? []
const labels = (reply: ChatReply) => buttons(reply).map((b) => b.text)
function callback(reply: ChatReply, label: string) {
  const button = buttons(reply).find((b) => b.text === label)
  if (!button) throw Error('Missing ' + label + ' in ' + labels(reply).join(', '))
  expect(Buffer.byteLength(button.callback)).toBeLessThanOrEqual(64)
  return button.callback
}
function tap(reply: ChatReply, ...titles: string[]) {
  for (const title of titles) reply = chat(db, 7, { callback: callback(reply, title) })
  return reply
}
const first = () => tap(send(), 'Записать подход', 'Спина', 'Тяга верхнего блока')
const edit = 'Изменить последний подход'
const save = 'Сохранить изменения'

it('указывает усилие отдельно от разминки в тексте, карточке, статусе и при исправлении', () => {
  const typed = send('разминка верхний блок 20х8 рабочий')
  const line = '20 кг × 8\nУсилие · Рабочий'
  expect(typed.text).toContain('Разминка · Тяга верхнего блока\n' + line)
  const saved = tap(typed, 'Сохранить')
  expect(saved.text).toContain('Записано\nРазминка · Тяга верхнего блока\n' + line)
  expect(send().text).toContain('Последний подход · Разминка\nТяга верхнего блока · ' + line)
  const draft = tap(saved, edit)
  expect(draft.text).toContain('Изменить · Разминка\nТяга верхнего блока\n' + line)
  expect(labels(draft)).toContain('✓ Разминка')
  const revised = tap(draft, 'Усилие · Рабочий ▾', 'Запас 2+', save)
  expect(revised.text).toContain('Разминка\nТяга верхнего блока\n20 кг × 8\nУсилие · Запас 2+')
  expect(tap(revised, 'Удалить последний подход').text).toContain('Усилие · Запас 2+')
  const warmup = tap(first(), 'Разминка')
  expect(warmup.text).toContain('Разминка\nТяга верхнего блока\n45 кг × 10\nУсилие · Рабочий')
  expect(tap(warmup, 'Записать').text).toContain(
    'Записано ✓ · Разминка\nТяга верхнего блока\n45 кг × 10\nУсилие · Рабочий',
  )
  expect(current()?.sets).toMatchObject([
    { warmup: true, effort: 'easy' },
    { warmup: true, effort: 'work' },
  ])
})

it('разделяет рабочие подходы и разминку в плане, итогах и объёме', () => {
  const goal = { sets: 1, minReps: 10, maxReps: 10, rest: 90 }
  const program = {
    id: 'upper',
    name: 'Верх',
    exercises: ['pulldown', 'chest-press'].map((stationId) => ({ stationId, ...goal })),
  }
  db.commit(7, { revision: read().revision, operationId: 'program', action: { type: 'saveProgram', program } })
  const card = tap(send(), 'Мои программы', 'Верх', 'Начать тренировку', 'Разминка', '−2.5 кг', 'Записать')
  expect(current()?.sets).toMatchObject([{ warmup: true, kg: 42.5 }])
  expect(card.text).toContain('Разминка')
  expect(card.text).not.toContain('Подход 1 из 1')
  expect(labels(card)).not.toContain('Дальше · Жим от груди сидя')
  const status = send()
  expect(status.text).toContain('0 подходов')
  expect(status.text).toContain('Разминка · 1 подход')
  expect(status.text).not.toContain('Объём')
  const work = tap(status, 'Ещё подход')
  expect(work.text).toContain('Подход 1 из 1')
  expect(work.text).toContain('45 кг × 10')
  const done = tap(work, 'Записать')
  expect(done.text).toContain('Подход 1 из 1')
  expect(done.text).toContain('По плану · Жим от груди сидя\n40 кг × 10')
  expect(tap(done, 'Дальше · Жим от груди сидя').text).toContain('40 кг × 10')
  const finish = tap(send(), 'Завершить', 'Да, завершить')
  expect(finish.text).toContain('Верх\nРабочие · 1 подход')
  expect(finish.text).toContain('Разминка · 1 подход')
  expect(finish.text).toContain('Объём · 450 кг')
})

it('показывает прошлый рабочий результат в обоих черновиках, пропуская разминку и текущее занятие', () => {
  tap(send('верхний блок 55х7'), 'Сохранить')
  tap(send('верхний блок 50х9 запас 2'), 'Сохранить')
  const warmup = send('разминка верхний блок 20х8 сиденье 3')
  expect(warmup.text).toContain('Разминка')
  tap(warmup, 'Сохранить', 'Завершить', 'Да, завершить')
  const past = 'В прошлый раз · 50 кг × 9\nУсилие · Запас 2+'
  expect(first().text).toContain(past)
  expect(send('верхний блок 45х6').text).toContain(past)
  expect(tap(send('верхний блок 45х6'), 'Сохранить', 'Ещё подход').text).toContain(past)
  expect(send('жим ногами 95х8').text).not.toContain('В прошлый раз')
})

it('исправляет последний подход на месте, сохраняя время, идентификатор и предыдущие подходы', () => {
  const card = tap(first(), 'Записать', 'Ещё подход', 'Записать')
  const [one, two] = current()!.sets
  const draft = tap(card, edit)
  expect(draft.text).toContain('Подход 2')
  expect(labels(draft)).not.toContain('Тренажёр занят')
  expect(labels(draft)).not.toContain('Записать')
  const changed = tap(draft, 'Разминка', '+2.5 кг', '+1', 'Усилие · Рабочий ▾', 'Запас 2+')
  expect(current()?.sets).toEqual([one, two])
  const token = callback(changed, save)
  expect(chat(db, 8, { callback: token }).notice).toBeTruthy()
  const updated = tap(changed, save)
  expect(updated.text).toContain('Исправлено')
  expect(chat(db, 7, { callback: token }).notice).toBeTruthy()
  expect(current()?.sets).toEqual([one, { ...two, kg: 47.5, reps: 11, effort: 'easy', warmup: true }])
  expect(send().text).toContain('Объём · 450 кг')
  tap(updated, edit, 'Рабочий подход', save)
  expect(current()?.sets.at(-1)?.warmup).toBeFalsy()
  expect(send().text).toContain('2 подхода')
})

it('отмена, другая правка и новый подход делают старое сохранение недоступным', () => {
  const draft = tap(first(), 'Записать', edit, '+1')
  const old = callback(draft, save)
  const before = read()
  const home = tap(draft, 'Отмена')
  expect(chat(db, 7, { callback: old }).notice).toBeTruthy()
  expect(read()).toEqual(before)
  const pending = tap(home, edit, '+1')
  tap(send(), edit, '−1', save)
  expect(tap(pending, save).notice).toBeTruthy()
  const second = tap(send(), edit, '+1')
  tap(send('верхний блок 50х8'), 'Сохранить')
  expect(tap(second, save).notice).toBeTruthy()
  expect(current()?.sets.map((s) => s.reps)).toEqual([9, 8])
})

it('дискомфорт на разминке запрещает новые подходы, но ошибочную оценку можно исправить', () => {
  const stopped = tap(send('верхний блок 25х10 разминка дискомфорт'), 'Сохранить')
  expect(current()?.sets).toMatchObject([{ warmup: true, effort: 'pain' }])
  expect(stopped.text).toContain('Прервите упражнение')
  expect(labels(stopped)).not.toContain('Ещё подход')
  expect(send('верхний блок 25х10 разминка').text).toContain('дискомфорт')
  const changed = tap(stopped, edit, 'Рабочий подход', save)
  expect(labels(changed)).not.toContain('Ещё подход')
  const open = tap(changed, edit, 'Усилие · Дискомфорт ▾', 'Рабочий', save)
  expect(labels(open)).toContain('Ещё подход')
  expect(current()?.sets).toMatchObject([{ effort: 'work' }])
  const blocked = tap(open, 'Ещё подход', 'Разминка', 'Усилие · Рабочий ▾', 'Дискомфорт', 'Записать')
  expect(labels(blocked)).not.toContain('Ещё подход')
  expect(send('верхний блок 25х10').text).toContain('дискомфорт')
})
