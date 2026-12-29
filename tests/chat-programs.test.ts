import { afterEach, beforeEach, expect, it } from 'vitest'
import { chat, type ChatReply } from '../server/chat.ts'
import { Journal } from '../server/store.ts'
import { catalog } from '../src/domain/catalog.ts'
import { active, type Action } from '../src/state.ts'

let db: Journal
beforeEach(() => {
  db = new Journal(':memory:')
})
afterEach(() => db.close())

const goal = { sets: 2, minReps: 4, maxReps: 6, rest: 175 }
const program = {
  id: 'p'.repeat(80),
  name: 'Верх · понедельник',
  exercises: [
    { stationId: 'pulldown', ...goal },
    { stationId: 'chest-press', sets: 1, minReps: 15, maxReps: 15, rest: 45 },
  ],
}
const read = () => db.read(7)
const current = () => active(read().diary)
const send = (text = '/start') => chat(db, 7, { text })
const buttons = (reply: ChatReply) => reply.rows?.flat() ?? reply.buttons ?? []
const labels = (reply: ChatReply) => buttons(reply).map((b) => b.text)
function commit(action: Action) {
  const { revision } = read()
  expect(db.commit(7, { revision, operationId: 'test-' + revision, action }).status).toBe(200)
}
function callback(reply: ChatReply, name: string | RegExp) {
  const button = buttons(reply).find((b) => (typeof name === 'string' ? b.text === name : name.test(b.text)))
  if (!button) throw Error('No button ' + name + ' in ' + labels(reply).join(', '))
  expect(Buffer.byteLength(button.callback)).toBeLessThanOrEqual(64)
  return button.callback
}
function tap(reply: ChatReply, ...names: (string | RegExp)[]) {
  for (const name of names) reply = chat(db, 7, { callback: callback(reply, name) })
  return reply
}
const preview = (reply = send()) => tap(reply, 'Мои программы', program.name)
const launch = () => {
  commit({ type: 'saveProgram', program })
  return tap(preview(), 'Начать тренировку')
}

it('после удаления последнего подхода предлагает убрать из плана только пустые упражнения', () => {
  tap(launch(), 'Разминка', 'Записать')
  const warmup = current()!.sets[0]
  const logged = tap(send('жим от груди 40×15'), 'Сохранить')
  expect(labels(logged)).not.toContain('Убрать из плана')
  const removed = tap(logged, 'Удалить последний подход', 'Да, удалить')
  expect(removed.text).toContain('«Жим от груди сидя» осталось без подходов')
  const list = tap(removed, 'Убрать из плана')
  expect(labels(list)).toEqual(['Жим от груди сидя', 'К тренировке'])
  const before = read()
  const confirm = tap(list, 'Жим от груди сидя')
  expect(confirm.text).toContain('Убрать «Жим от груди сидя» из плана текущей тренировки?')
  const cancelled = callback(confirm, 'Да, убрать')
  tap(confirm, 'Оставить')
  expect(chat(db, 7, { callback: cancelled }).notice).toBeTruthy()
  expect(read()).toEqual(before)
  const retry = tap(send('/status'), 'Убрать из плана', 'Жим от груди сидя')
  const approve = callback(retry, 'Да, убрать')
  expect(chat(db, 8, { callback: approve }).notice).toBeTruthy()
  expect(read()).toEqual(before)
  const done = tap(retry, 'Да, убрать')
  expect(done.text).toContain('«Жим от груди сидя» убрано')
  expect(labels(done)).not.toContain('Убрать из плана')
  expect(chat(db, 7, { callback: approve }).notice).toBeTruthy()
  expect(current()?.stationIds).toEqual(['pulldown'])
  expect(current()?.goals).toEqual({ pulldown: goal })
  expect(current()?.sets).toEqual([warmup])
  expect(read().diary.programs).toEqual([program])
  expect(read().revision).toBe(before.revision + 1)
})

it('отклоняет старое подтверждение после нового подхода и защищает уже записанные подходы', () => {
  launch()
  const pending = tap(send('/status'), 'Упражнения в плане', 'Убрать из плана', 'Тяга верхнего блока')
  tap(send('верхний блок 45×6'), 'Сохранить')
  const before = read()
  expect(tap(pending, 'Да, убрать').notice).toBeTruthy()
  const list = tap(send('/status'), 'Убрать из плана')
  expect(labels(list)).not.toContain('Тяга верхнего блока')
  expect(labels(list)).toContain('Жим от груди сидя')
  expect(read()).toEqual(before)
})

it('оставляет отмену тренировки, когда в плане остаётся единственное пустое упражнение', () => {
  launch()
  const single = tap(send('/status'), 'Убрать из плана', 'Жим от груди сидя', 'Да, убрать')
  expect(labels(single)).not.toContain('Убрать из плана')
  expect(current()?.stationIds).toEqual(['pulldown'])
  tap(single, 'Отменить пустую тренировку', 'Да, отменить')
  expect(current()).toBeUndefined()
  expect(read().diary.programs).toEqual([program])
})

it('показывает все пустые упражнения на страницах выбора и убирает только выбранное', () => {
  const exercises = catalog.slice(0, 9).map(({ id }) => ({ stationId: id, ...goal }))
  commit({ type: 'saveProgram', program: { ...program, exercises } })
  tap(preview(), 'Начать тренировку')
  const second = tap(send('/status'), 'Убрать из плана', 'Ещё ›')
  expect(labels(second)).toContain('‹ Назад')
  tap(second, catalog[8].name, 'Да, убрать')
  expect(current()?.stationIds).toEqual(catalog.slice(0, 8).map((s) => s.id))
  expect(read().diary.programs?.[0].exercises).toEqual(exercises)
})

it('показывает план из Mini App и открывает первый подход только после подтверждения', () => {
  const home = send()
  const empty = tap(home, 'Мои программы')
  expect(empty.showApp).toBe(true)
  expect(empty.text).toContain('«Зал» → «Мои программы»')
  expect(labels(home)).not.toContain('Повторить прошлую тренировку')
  commit({ type: 'saveProgram', program })
  const before = read()
  const card = preview(home)
  expect(card.text).toContain('1. Тяга верхнего блока\n2 подхода по 4–6 повт. · отдых 175 с')
  expect(card.text).toContain('2. Жим от груди сидя\n1 подход по 15 повт. · отдых 45 с')
  expect(read()).toEqual(before)
  const start = callback(card, 'Начать тренировку')
  expect(chat(db, 8, { callback: start }).notice).toBeTruthy()
  const draft = tap(card, 'Начать тренировку')
  expect(current()).toMatchObject({
    name: program.name,
    stationIds: ['pulldown', 'chest-press'],
    sets: [],
    goals: { pulldown: goal },
  })
  expect(draft.text).toContain('Подход 1 из 2')
  expect(draft.text).toContain('45 кг × 5')
  expect(chat(db, 7, { callback: start }).notice).toBeTruthy()
  expect(tap(home, 'Мои программы').text).toContain('Сначала заверши')
  expect(read().diary.sessions).toHaveLength(1)
  const one = tap(draft, 'Записать')
  expect(one.text).toContain('Отдых · 175 с')
  const two = tap(one, 'Ещё подход', 'Записать')
  expect(two.text).toContain('Подход 2 из 2')
  const next = tap(two, 'Дальше · Жим от груди сидя')
  expect(next.text).toContain('40 кг × 15')
  expect(tap(next, 'Записать').text).toContain('Отдых · 45 с')
})

it('повторяет завершённую тренировку без подходов из истории после удаления программы', () => {
  const card = tap(launch(), 'Записать', 'Завершить', 'Да, завершить')
  const completed = read().diary.sessions[0]
  expect(completed.sets).toHaveLength(1)
  commit({ type: 'deleteProgram', programId: program.id })
  const repeat = tap(card, 'Повторить прошлую тренировку')
  expect(repeat.text).toContain(program.name)
  expect(current()).toBeUndefined()
  const draft = tap(repeat, 'Начать тренировку')
  expect(draft.text).toContain('45 кг × 6')
  expect(current()).toMatchObject({ stationIds: completed.stationIds, goals: completed.goals, sets: [] })
  expect(current()?.id).not.toEqual(completed.id)
  expect(read().diary.sessions[0]).toEqual(completed)
})

it('не запускает изменённую программу по старой кнопке и не пропускает скрытые станции', () => {
  commit({ type: 'saveProgram', program })
  const card = preview()
  commit({ type: 'hide', stationId: 'chest-press', hidden: true })
  expect(tap(card, 'Начать тренировку').notice).toBeTruthy()
  const blocked = preview()
  expect(blocked.text).toContain('скрыт тренажёр «Жим от груди сидя»')
  expect(labels(blocked)).not.toContain('Начать тренировку')
  expect(blocked.showApp).toBe(true)
  expect(current()).toBeUndefined()
})

it('делит длинные списки на страницы и возвращается на нужную страницу программ', () => {
  const exercises = catalog.slice(0, 15).map(({ id }) => ({ stationId: id, ...goal }))
  for (let i = 1; i <= 9; i++) commit({ type: 'saveProgram', program: { id: 'p' + i, name: 'День ' + i, exercises } })
  const card = tap(send(), 'Мои программы', 'Ещё ›', 'День 8', 'Ещё ›', 'Ещё ›')
  expect(card.text).toContain('15. ' + catalog[14].name)
  expect(labels(card)).not.toContain('Ещё ›')
  expect(labels(tap(card, 'К программам'))).toContain('День 9')
  expect(current()).toBeUndefined()
})

it('переносит настройки при цепочке замен, сохраняя исходный черновик и программу', () => {
  const first = tap(launch(), '+1')
  const before = read()
  const alt = tap(first, 'Тренажёр занят', /^Рычажная вертикальная тяга/)
  expect(alt.text).toContain('2 подхода по 4–6 повт. · отдых 175 с')
  const original = tap(alt, '−1', 'Тренажёр занят', 'Исходный вариант')
  expect(original.text).toBe(first.text)
  const second = tap(
    original,
    'Тренажёр занят',
    /^Рычажная вертикальная тяга/,
    'Тренажёр занят',
    /^Тяга сверху в кроссовере/,
  )
  expect(read()).toEqual(before)
  expect(tap(second, 'Записать').text).toContain('Отдых · 175 с')
  expect(current()).toMatchObject({
    stationIds: ['cable-pull', 'chest-press'],
    goals: { pulldown: goal, 'cable-pull': goal },
  })
  expect(read().diary.programs).toEqual([program])
  expect(read().revision).toBe(before.revision + 1)
})

it('согласует цели и отдых в текстовом черновике и при дискомфорте не предлагает этот подход снова', () => {
  launch()
  const draft = send('верхний блок 50х5')
  expect(draft.text).toContain('2 подхода по 4–6 повт. · отдых 175 с')
  const alt = tap(draft, 'Тренажёр занят', /^Рычажная вертикальная тяга/)
  const saved = tap(alt, 'Сохранить')
  expect(saved.text).toContain('Отдых 175 с')
  expect(current()?.goals?.['plate-pull']).toEqual(goal)
  const stopped = tap(send('тяга рычажная сверху 40х5 дискомфорт'), 'Сохранить')
  expect(stopped.text).not.toMatch(/Отдых|Далее/)
  expect(labels(stopped)).not.toContain('Ещё подход')
  expect(labels(stopped)).toContain('Дальше · Жим от груди сидя')
})
