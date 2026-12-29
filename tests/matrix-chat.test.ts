import { afterEach, beforeEach, expect, it } from 'vitest'
import { chat, type ChatReply } from '../server/chat.ts'
import { Journal } from '../server/store.ts'
import type { StackProfile } from '../src/model.ts'
import { active } from '../src/state.ts'

let db: Journal
beforeEach(() => {
  db = new Journal(':memory:')
})
afterEach(() => db.close())

const read = () => db.read(7)
const latest = () => active(read().diary)?.sets.at(-1)
const send = (text = '/status') => chat(db, 7, { text })
const buttons = (reply: ChatReply) => reply.rows?.flat() ?? reply.buttons ?? []
const labels = (reply: ChatReply) => buttons(reply).map((b) => b.text)
const edit = 'Изменить последний подход'
const save = 'Сохранить изменения'
const enter = 'Ввести вес, кг'
const apply = 'Применить'
const first = () => tap(send(), 'Записать подход', 'Грудь', 'Жим от груди сидя')
function tap(reply: ChatReply, ...titles: (string | RegExp)[]) {
  for (const title of titles) {
    const button = buttons(reply).find((b) => (typeof title === 'string' ? b.text === title : title.test(b.text)))
    if (!button) throw Error('Missing ' + title + ' in ' + labels(reply).join(', ') + '\n' + reply.text)
    expect(Buffer.byteLength(button.callback)).toBeLessThanOrEqual(64)
    reply = chat(db, 7, { callback: button.callback })
  }
  return reply
}
function configure(profile: StackProfile | null = { kind: 'matrix240' }, stationId = 'chest-press') {
  const { revision } = read()
  const action = { type: 'stackProfile', stationId, profile } as const
  expect(db.commit(7, { revision, operationId: 'profile_' + revision, action }).status).toBe(200)
}

it('распознаёт фунты только на подходящей шкале и показывает соседние значения в единицах ввода', () => {
  const text = 'жим от груди 110 lb × 10'
  expect(send(text).buttons).toBeUndefined()
  configure()
  expect(chat(db, 8, { text }).buttons).toBeUndefined()
  expect(send('жим от груди 111 lbs × 10').text).toContain('110 и 112.5 lb')
  expect(send('жим от груди 113×10').text).toContain('111.4 кг')
  expect(send('жим от груди 50×10').text).toContain('Штырь 110 lb (50 кг)')
  expect(send(text).text).toContain('50 кг × 10')
  for (const unit of ['LBS', 'фунтов', 'фунта', 'фунт']) {
    const draft = send('жим от груди 112,5 ' + unit + ' x10')
    expect(draft.text).toContain('51.1 кг × 10')
    expect(draft.text).toContain('Штырь 110 lb (50 кг) · Колесо +2.5 lb')
  }
  expect(latest()).toBeUndefined()
})

it('настраивает плитки и колесо отдельно, сохраняет и редактирует исходную шкалу после сброса', () => {
  configure()
  const step = tap(first(), '+2.5 lb', '+10 lb', /^Штырь /, '110')
  expect(step.text).toContain('51.1 кг × 10')
  expect(labels(step)).toContain('✓ +2.5 lb')
  const lastPin = tap(step, 'Штырь 110 lb ▾', '130–240', '240', '+7.5 lb')
  expect(lastPin.text).toContain('111.4 кг × 10')
  expect(labels(lastPin)).not.toContain('+10 lb')
  const recorded = tap(lastPin, 'Записать')
  expect(recorded.text).toContain('Штырь 240 lb (108 кг) · Колесо +7.5 lb')
  expect(latest()).toMatchObject({ kg: 111.4, stackProfile: { kind: 'matrix240' } })
  configure(null)
  expect(tap(recorded, edit).notice).toBeTruthy()
  expect(send().text).toContain('Штырь 240 lb')
  const corrected = tap(send(), edit, '−10 lb', '0 lb', save)
  expect(latest()).toMatchObject({ kg: 104, stackProfile: { kind: 'matrix240' } })
  expect(tap(corrected, 'Ещё подход').text).not.toContain('Штырь')
  tap(send(), 'Завершить', 'Да, завершить')
  expect(first().text).toContain('В прошлый раз · 104 кг × 10\nУсилие · Рабочий\nВсего · 230 lb')
})

it('не переводит прежние записи на новую шкалу и не переиспользует старый черновик', () => {
  tap(send('жим от груди 57,5×10'), 'Сохранить')
  const draft = send('жим от груди 40×10')
  configure()
  expect(tap(draft, 'Сохранить').text).toContain('устарел')
  const original = tap(send(), edit)
  expect(original.text).not.toContain('Штырь')
  tap(original, '+2.5 кг', save)
  expect(latest()?.kg).toBe(60)
  expect(latest()?.stackProfile).toBeUndefined()
  const next = tap(send(), 'Ещё подход')
  expect(next.text).toContain('59 кг × 10')
  expect(next.text).toContain('Штырь 130 lb')
})

it('учитывает переход с 10 на 15 lb и отдельный шаг тяжёлого стека', () => {
  configure({ kind: 'matrix265' })
  const middle = tap(send('жим от груди 160 lb ×10'), 'Сохранить', edit)
  expect(labels(middle)).toEqual(expect.arrayContaining(['−10 lb', '+15 lb']))
  expect(tap(middle, '+15 lb').text).toContain('Штырь 175 lb (79 кг)')
  configure({ kind: 'matrix400' })
  const heavy = tap(send('жим от груди 400 lb ×10'), 'Сохранить', edit, '−20 lb', '+15 lb')
  expect(heavy.text).toContain('Штырь 380 lb (171 кг) · Колесо +15 lb')
  expect(heavy.text).toContain('177.8 кг')
})

it('учитывает шкалу с дробным шагом и список произвольных весов', () => {
  configure({ kind: 'metric', startKg: 1.1, stepKg: 1.1, maxKg: 44 })
  const draft = first()
  expect(labels(draft)).toEqual(expect.arrayContaining(['−1.1 кг', '+1.1 кг']))
  configure({ kind: 'labels', labels: [10.1, 21.2, 30.02, 45] })
  const custom = first()
  expect(labels(custom)).toEqual(expect.arrayContaining(['−8.82 кг', '30.02 кг ▾', '+14.98 кг']))
  tap(custom, '+14.98 кг', 'Записать')
  expect(latest()).toMatchObject({ kg: 45, stackProfile: { kind: 'labels' } })
})

it('принимает произвольный вес только с кг, позволяет повторить, исправить и вернуться на шкалу', () => {
  const issue = send('жим от груди 52,3 × 10')
  expect(issue.text).toContain('50 и 52.5 кг')
  expect(issue.text).toContain('добавьте «кг»')
  expect(issue.buttons).toBeUndefined()
  for (const value of ['-1', '0', '1500.01', '52,312'])
    expect(send(`жим от груди ${value} кг × 10`).buttons).toBeUndefined()
  expect(send('жим ногами 12 кг × 10').buttons).toBeUndefined()
  expect(send('гравитрон 45 кг × 10').buttons).toBeUndefined()
  const recorded = tap(send('жим от груди 52,3 кг × 10'), 'Сохранить')
  expect(latest()).toMatchObject({ kg: 52.3, manualWeight: true })
  const repeat = tap(recorded, 'Ещё подход')
  expect(repeat.text).toContain('Вес указан вручную')
  expect(labels(repeat)).toEqual(expect.arrayContaining(['−2.3 кг', '52.3 кг ▾', '+0.2 кг']))
  const revised = tap(repeat, 'Записать', edit, '+1', 'Усилие · Рабочий ▾', 'Запас 2+', save)
  expect(latest()).toMatchObject({ kg: 52.3, manualWeight: true, reps: 11, effort: 'easy' })
  tap(revised, edit, '52.3 кг ▾', '52.5', save)
  expect(latest()?.kg).toBe(52.5)
  expect(latest()?.manualWeight).toBeUndefined()
  expect(active(read().diary)?.sets[0]).toMatchObject({ kg: 52.3, manualWeight: true })
})

it('не придумывает положение штыря для ручного веса и сбрасывает ручной ввод при замене', () => {
  configure()
  const draft = send('жим от груди 52.37 кг ×10')
  expect(draft.text).not.toContain('Штырь')
  const swap = tap(draft, 'Тренажёр занят', /^Рычажный жим от груди/, 'Сохранить')
  expect(swap.text).toContain('Записано')
  expect(latest()?.stationId).toBe('plate-press')
  expect(latest()?.manualWeight).toBeUndefined()
  expect(latest()?.stackProfile).toBeUndefined()
})

it('возвращает настройки стека при выборе соседнего деления после ручного ввода', () => {
  configure()
  const draft = tap(send('жим от груди 52.37 кг ×10'), 'Сохранить', edit, '+1', save)
  expect(latest()).toMatchObject({ kg: 52.37, reps: 11, manualWeight: true, stackProfile: { kind: 'matrix240' } })
  const next = tap(draft, edit, '−0.07 кг')
  expect(next.text).toContain('Штырь 110 lb (50 кг) · Колесо +5 lb')
  expect(next.text).not.toContain('вручную')
  tap(next, save)
  expect(latest()?.kg).toBe(52.3)
  expect(latest()?.manualWeight).toBeUndefined()
})

it('блокирует повтор при дискомфорте для обоих способов ввода', () => {
  configure()
  const recorded = tap(send('жим от груди 52.37 кг ×10 дискомфорт'), 'Сохранить')
  expect(labels(recorded)).not.toContain('Ещё подход')
  expect(send('жим от груди 110 lb ×10').text).toContain('дискомфорт')
  expect(send('жим от груди 53 кг ×10').text).toContain('дискомфорт')
})

it('скрывает недоступные при текущем весе тела настройки противовеса', () => {
  db.commit(7, {
    revision: read().revision,
    operationId: 'measure',
    action: { type: 'measure', value: { at: Date.now(), bodyKg: 52 } },
  })
  configure({ kind: 'matrix200' }, 'dips')
  expect(send('брусья 115 lb × 10').text).toContain('112.5 lb')
  const draft = tap(send('брусья 110 lb × 10'), 'Сохранить', edit)
  expect(labels(draft)).toContain('+2.5 lb')
  expect(labels(draft)).not.toContain('+5 lb')
  expect(labels(draft)).not.toContain('+10 lb')
  configure({ kind: 'labels', labels: [60, 80] }, 'dips')
  expect(send('брусья').text).toContain('нет противовеса меньше веса тела (52 кг)')
  const empty = tap(send(), 'Ещё подход')
  expect(empty.text).toContain('нет противовеса меньше веса тела (52 кг)')
  expect(tap(empty, enter, '3', '7', apply).text).toContain('Противовес 37 кг')
  const repeated = tap(send('брусья 40 кг × 10'), 'Сохранить', 'Ещё подход')
  expect(repeated.text).toContain('Вес указан вручную')
  expect(labels(repeated)).toContain('40 кг ▾')
})

it('вводит вес с клавиатуры через список штырей и меняет только черновик до записи', () => {
  configure()
  const before = read()
  const keypad = tap(first(), '+1', /^Штырь /, enter)
  expect(labels(keypad)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', '⌫', 'Отмена', apply])
  const draft = tap(keypad, '5', '2', ',', '8', '⌫', '3', '7', apply)
  expect(draft.text).toContain('52.37 кг × 11')
  expect(draft.text).toContain('Вес указан вручную')
  expect(draft.text).not.toContain('Штырь')
  expect(read()).toEqual(before)
  const saved = tap(draft, 'Записать')
  expect(latest()).toMatchObject({ kg: 52.37, reps: 11, manualWeight: true, stackProfile: { kind: 'matrix240' } })
  const id = latest()?.id
  const corrected = tap(saved, edit, '52.37 кг ▾', enter, '5', '3', ',', '2', apply)
  expect(corrected.text).toContain('53.2 кг × 11')
  expect(latest()?.kg).toBe(52.37)
  const changed = tap(corrected, save)
  expect(latest()).toMatchObject({ id, kg: 53.2, manualWeight: true })
  const back = tap(changed, edit, '53.2 кг ▾', enter, '5', '1', ',', '1', apply)
  expect(back.text).toContain('Штырь 110 lb (50 кг) · Колесо +2.5 lb')
  tap(back, save)
  expect(latest()).toMatchObject({ id, kg: 51.1 })
  expect(latest()?.manualWeight).toBeUndefined()
  expect(active(read().diary)?.sets).toHaveLength(1)
})

it('отменяет ввод с клавиатуры, ограничивает точность и проверяет границы веса', () => {
  const before = read()
  const start = first()
  const keypad = tap(start, '40 кг ▾', enter, apply)
  expect(keypad.text).toContain('Введите вес')
  const zero = tap(keypad, '0', apply)
  expect(zero.text).toContain('больше нуля')
  const heavy = tap(zero, '1', '5', '0', '0', ',', '0', '1', apply)
  expect(heavy.text).toContain('Максимальный вес')
  const extra = tap(heavy, '2')
  expect(extra.text).toContain('два знака')
  expect(extra.text).toContain('1500,01 кг')
  const cancelled = tap(extra, 'Отмена')
  expect(cancelled.text).toEqual(start.text)
  const minimum = tap(cancelled, '40 кг ▾', enter, ',', '0', '1', apply)
  expect(minimum.text).toContain('0.01 кг × 10')
  expect(read()).toEqual(before)
})

it('на клавиатуре проверяет базу тренажёра и противовес по замеру на момент записи', () => {
  const plate = tap(send('жим ногами 95×10'), 'Сохранить', edit, '95 кг ▾', enter, '3', '4', apply)
  expect(plate.text).toContain('35 кг')
  const measure = (bodyKg: number) =>
    db.commit(7, {
      revision: read().revision,
      operationId: 'measure_' + bodyKg,
      action: { type: 'measure', value: { at: Date.now(), bodyKg } },
    })
  measure(70)
  tap(send('брусья 40×10'), 'Сохранить')
  measure(85)
  const assisted = tap(send(), edit, '40 кг ▾', enter, '7', '1', apply)
  expect(assisted.text).toContain('меньше 70 кг')
  expect(latest()).toMatchObject({ bodyKg: 70, kg: 40 })
})
