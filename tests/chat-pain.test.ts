import { afterEach, beforeEach, expect, it } from 'vitest'
import { chat, type ChatReply } from '../server/chat.ts'
import { Journal } from '../server/store.ts'
import { active } from '../src/state.ts'

let db: Journal
beforeEach(() => {
  db = new Journal(':memory:')
})
afterEach(() => db.close())

const send = (text: string) => chat(db, 7, { text })
const buttons = (card: ChatReply) => card.rows?.flat() ?? card.buttons ?? []
const labels = (card: ChatReply) => buttons(card).map((b) => b.text)
function tap(card: ChatReply, ...titles: string[]) {
  for (const title of titles) {
    const choice = buttons(card).find((b) => b.text === title)
    if (!choice) throw Error('Missing ' + title)
    card = chat(db, 7, { callback: choice.callback })
  }
  return card
}
const stop = () => tap(send('верхний блок 50×10 дискомфорт'), 'Сохранить')

it('после дискомфорта не предлагает вес или повторную запись через текст и старые черновики', () => {
  const saved = stop()
  expect(saved.text).toContain('Прервите упражнение')
  expect(saved.text).not.toMatch(/Отдых|Далее/)
  expect(labels(saved)).not.toContain('Ещё подход')
  const before = db.read(7)
  expect(send('верхний блок 45').text).not.toContain('верхний блок 57.5')
  for (const text of ['верхний блок 45×8', 'Тяга верхнего блока 45х8 рабочий', 'тяга сверху', 'верхний блок 0x10']) {
    const blocked = send(text)
    expect(blocked.text).toContain('дискомфорт')
    expect(blocked.text).not.toContain('кг')
    expect(labels(blocked)).toEqual(['Сменить упражнение', 'К тренировке'])
  }
  // Drafts created by an earlier release may still have the current revision.
  const draft = { stationId: 'pulldown', kg: 45, reps: 8, effort: 'work' }
  const keyboard = db.createDraft(7, before.revision, JSON.stringify([{ page: 'log', draft }]), 'keyboard')
  const typed = db.createDraft(7, before.revision, 'верхний блок 45х8')
  for (const callback of [`np:${keyboard}:0`, `save:${typed}:0`]) {
    expect(chat(db, 7, { callback }).text).toContain('дискомфорт')
  }
  expect(db.read(7)).toEqual(before)
  expect(labels(chat(db, 8, { text: 'верхний блок 45х8' }))).toContain('Сохранить')
})

it('скрывает упражнение в списках до конца тренировки, сохраняя возможность выбрать другое', () => {
  stop()
  const status = send('/status')
  expect(status.text).toContain('дискомфорт')
  expect(labels(status)).not.toContain('Ещё подход')
  const groups = tap(status, 'Сменить упражнение')
  expect(labels(groups)).not.toContain('Недавние')
  expect(labels(groups)).not.toContain('В плане')
  const back = tap(groups, 'Спина')
  expect(labels(back)).not.toContain('Тяга верхнего блока')
  const saved = tap(back, 'Рычажная вертикальная тяга', 'Записать')
  expect(labels(saved)).toContain('Ещё подход')
  for (const list of [tap(saved, 'Упражнения в плане'), tap(send('/status'), 'Записать подход', 'Недавние')]) {
    expect(labels(list)).toContain('Рычажная вертикальная тяга')
    expect(labels(list)).not.toContain('Тяга верхнего блока')
  }
  expect(send('верхний блок 45x8').text).toContain('дискомфорт')
  expect(active(db.read(7).diary)?.sets).toHaveLength(2)
  tap(send('/status'), 'Завершить', 'Да, завершить')
  expect(labels(send('верхний блок 45x8'))).toContain('Сохранить')
})

it('после удаления ошибочно отмеченного подхода упражнение снова доступно', () => {
  tap(stop(), 'Удалить последний подход', 'Да, удалить')
  expect(labels(send('верхний блок 45x8'))).toContain('Сохранить')
})
