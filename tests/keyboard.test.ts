import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chat, type ChatReply } from '../server/chat.ts'
import { Journal } from '../server/store.ts'
import { active } from '../src/state.ts'
import { catalog } from '../src/domain/catalog.ts'

let db: Journal
beforeEach(() => {
  db = new Journal(':memory:')
})
afterEach(() => {
  db.close()
  vi.useRealTimers()
})
const start = () => chat(db, 7, { text: '/start' })
const buttons = (reply: ChatReply) => reply.rows?.flat() ?? []
function id(reply: ChatReply, title: string | RegExp) {
  const found = buttons(reply).find((b) => (typeof title === 'string' ? b.text === title : title.test(b.text)))
  if (!found) throw Error('Missing ' + title + ' in ' + JSON.stringify(buttons(reply).map((b) => b.text)))
  return found.callback
}
const tap = (reply: ChatReply, ...labels: (string | RegExp)[]) =>
  labels.reduce<ChatReply>((card, title) => {
    const callback = id(card, title)
    expect(Buffer.byteLength(callback)).toBeLessThanOrEqual(64)
    return chat(db, 7, { callback })
  }, reply)
const first = () => tap(start(), 'Записать подход', 'Спина', 'Тяга верхнего блока')
const read = () => db.read(7)
it('все упражнения доступны через страницы групп Telegram без записи в дневник', () => {
  const initial = read()
  const found: string[] = []
  for (const group of ['Грудь', 'Спина', 'Плечи', 'Руки', 'Ноги', 'Ягодицы', 'Пресс']) {
    let page = tap(start(), 'Записать подход', group)
    for (let n = 0; n <= catalog.length; n++) {
      const labels = buttons(page).map((button) => button.text)
      const names = labels
        .slice(0, labels.indexOf('К группам'))
        .filter((label) => !['‹ Назад', 'Ещё ›'].includes(label))
      found.push(...names)
      if (!labels.includes('Ещё ›')) break
      page = tap(page, 'Ещё ›')
    }
  }
  expect(found.sort()).toEqual(catalog.map((s) => (s.name.length > 40 ? s.name.slice(0, 39) + '…' : s.name)).sort())
  expect(read()).toEqual(initial)
})

it('от выбора до итогов без ввода текста, с общим дневником и без дублей', () => {
  const init = read()
  const home = start()
  expect(home.text).not.toMatch(/отправьте|напишите|введите|х10/i)
  let card = tap(
    home,
    'Записать подход',
    'Спина',
    'Тяга верхнего блока',
    '+2.5 кг',
    '+1',
    'Усилие · Рабочий ▾',
    'Запас 2+',
  )
  expect(card.text).toContain('47.5 кг × 11\nУсилие · Запас 2+')
  expect(read()).toEqual(init)
  const save = id(card, 'Записать')
  expect(chat(db, 8, { callback: save }).notice).toBeTruthy()
  card = tap(card, 'Записать')
  expect(chat(db, 7, { callback: save }).notice).toBeTruthy()
  expect(active(read().diary)?.sets).toMatchObject([{ stationId: 'pulldown', kg: 47.5, reps: 11, effort: 'easy' }])
  card = tap(card, 'Ещё подход')
  expect(card.text).toContain('47.5 кг × 12')
  card = tap(card, 'Записать', 'Завершить')
  expect(card.text).toContain('2 подхода')
  expect(active(read().diary)).toBeDefined()
  card = tap(card, 'Да, завершить')
  expect(card.text).toContain('Тренировка завершена')
  expect(active(read().diary)).toBeUndefined()
  expect(read().diary.sessions[0].sets).toHaveLength(2)
  expect(tap(card, 'Записать подход', 'Недавние', 'Тяга верхнего блока').text).toContain('47.5 кг × 12')
})
it('показывает только доступные значения, учитывает усилие, даёт удалить и отменить пустую тренировку', () => {
  const picked = tap(
    first(),
    '45 кг ▾',
    '57.5',
    '10 повт. ▾',
    '13–24',
    '15',
    'Усилие · Рабочий ▾',
    'Дискомфорт',
    'Записать',
  )
  expect(picked.text).toContain('57.5 кг × 15')
  expect(buttons(picked).map((b) => b.text)).not.toContain('Ещё подход')
  const again = tap(picked, 'Удалить последний подход', 'Оставить')
  expect(active(read().diary)?.sets).toHaveLength(1)
  const empty = tap(again, 'Удалить последний подход', 'Да, удалить')
  expect(active(read().diary)?.sets).toHaveLength(0)
  tap(empty, 'Отменить пустую тренировку', 'Да, отменить')
  expect(read().diary.sessions).toEqual([])
})
it('не принимает сохранение после отмены, изменения дневника или истечения 30 минут', () => {
  vi.useFakeTimers()
  const oldStart = start()
  const card = first()
  const save = id(card, 'Записать')
  tap(card, 'К тренировке')
  expect(chat(db, 7, { callback: save }).notice).toBeTruthy()
  const canceled = id(first(), 'Записать')
  db.commit(7, {
    revision: read().revision,
    operationId: 'edit',
    action: { type: 'setup', stationId: 'pulldown', setup: { seat: 6 } },
  })
  expect(chat(db, 7, { callback: canceled }).notice).toBeTruthy()
  const expired = id(first(), 'Записать')
  vi.advanceTimersByTime(86400000)
  expect(chat(db, 7, { callback: expired }).notice).toBeTruthy()
  expect(tap(oldStart, 'Записать подход', 'Спина', 'Тяга верхнего блока').text).toContain('Сиденье 6')
  expect(read().diary.sessions).toHaveLength(0)
})
it('проверяет замер для противовеса и даёт выбрать замену без записи исходного упражнения', () => {
  const card = tap(start(), 'Записать подход', 'Спина', 'Подтягивания с противовесом')
  expect(card.text).toContain('укажи вес тела')
  expect(card.showApp).toBe(true)
  const swapped = tap(first(), 'Тренажёр занят', /^Рычажная вертикальная тяга/)
  expect(read().diary.sessions).toHaveLength(0)
  tap(swapped, 'Записать')
  expect(active(read().diary)?.stationIds).toEqual(['plate-pull'])
})
it('учитывает скрытые и пользовательские тренажёры с длинными идентификаторами', () => {
  const station = { ...catalog[0], name: 'Жим у окна', id: 'x'.repeat(80), aliases: [] }
  db.commit(7, { operationId: 'custom', revision: read().revision, action: { type: 'custom', station } })
  db.commit(7, {
    operationId: 'hide',
    revision: read().revision,
    action: { type: 'hide', stationId: catalog[0].id, hidden: true },
  })
  const chest = tap(start(), 'Записать подход', 'Грудь')
  expect(buttons(chest).map((b) => b.text)).not.toContain(catalog[0].name)
  tap(start(), 'Записать подход', 'Мои тренажёры', station.name, 'Записать')
  expect(active(read().diary)?.sets[0].stationId).toEqual(station.id)
})
