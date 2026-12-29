import { expect, it } from 'vitest'
import { spokenSet } from '../server/voice-parse.ts'
import { catalog } from '../src/domain/catalog.ts'
import { parseSet } from '../src/domain/quickParse.ts'
import type { Station } from '../src/model.ts'

function draft(text: string, stations = catalog) {
  const line = spokenSet(text, stations)
  if (!line) throw Error('No draft for ' + text)
  const result = parseSet(line, stations, 80)
  if ('error' in result) throw Error(`${text} → ${line} → ${result.error}`)
  return result.draft
}

it.each([
  [
    'Сгибание ног лёжа, двенадцать с половиной килограмм, десять повторений, разминка',
    'lying-curl',
    12.5,
    10,
    'work',
    true,
  ],
  ['Верхний блок пятьдесят семь и пять на десять', 'pulldown', 57.5, 10, 'work', false],
  ['Сгибании ног лёжа 12,5 килограммов, 10 повторений, разминка.', 'lying-curl', 12.5, 10, 'work', true],
  ['Сгибанию ног лёжа 12,5 на 10.', 'lying-curl', 12.5, 10, 'work', false],
  ['Режим от груди 50 на 10.', 'chest-press', 50, 10, 'work', false],
  ['Скажим ногами 180 на 12.', 'leg-press', 180, 12, 'work', false],
  ['жим ногами сто восемьдесят на двенадцать', 'leg-press', 180, 12, 'work', false],
  ['тяга верхнего блока 57,5 кг на 10 повторов рабочий', 'pulldown', 57.5, 10, 'work', false],
  ['жим от груди пятьдесят на десять дискомфорт', 'chest-press', 50, 10, 'pain', false],
  ['Разминка! Сгибание ног ЛЕЖА: 12.5кг, 10 раз. С дискомфортом.', 'lying-curl', 12.5, 10, 'pain', true],
  ['жим ногами под 45, 180 кг × 12 раз, в отказ.', 'leg-press', 180, 12, 'failure', false],
  ['верхний блок, вес сорок пять кило, десять повторений с запасом в два повтора', 'pulldown', 45, 10, 'easy', false],
  ['ВЕРХНИЙ БЛОК, 50х12, запас 2+', 'pulldown', 50, 12, 'easy', false],
  ['Верхний блок 50кгх10 повт. запас два плюс', 'pulldown', 50, 10, 'easy', false],
  ['гакк-присед, шестьдесят на восемь, до отказа', 'hack', 60, 8, 'failure', false],
  ['сведение бедер, 25 кг, двадцать одно повторение', 'adduct', 25, 21, 'work', false],
  ['гипер ноль килограммов на двадцать раз', 'hyper', 0, 20, 'work', false],
  ['Вертикальная тяга. 50x10. Усилие: дискомфорт. Разминка!', 'pulldown', 50, 10, 'pain', true],
  ['жим от груди разминка, тридцать килограммов, десять повторов', 'chest-press', 30, 10, 'work', true],
  ['верхний блок пятьдесят семь целых пять десятых на одиннадцать повторений', 'pulldown', 57.5, 11, 'work', false],
] as const)('разбирает один подход и сохраняет тип и усилие · %s', (text, stationId, kg, reps, effort, warmup) => {
  const result = draft(text)
  expect(result).toMatchObject({ stationId, kg, reps, effort })
  expect(Boolean(result.warmup)).toBe(warmup)
})

it('сохраняет ручной ввод только при явно названных килограммах, включая сотые', () => {
  for (const text of ['пятьдесят две целых три сотых', 'пятьдесят два запятая ноль три', '52,03']) {
    expect(draft('жим от груди ' + text + ' килограмма на десять')).toMatchObject({ kg: 52.03, manualWeight: true })
  }
  expect(draft('жим от груди шестьдесят с четвертью килограмм на семь')).toMatchObject({
    kg: 60.25,
    manualWeight: true,
  })
  const line = spokenSet('жим от груди 52,03 на 10', catalog)!
  expect(parseSet(line, catalog, 80)).toMatchObject({ error: 'weight', value: 52.03 })
  expect(parseSet(line, catalog, 80, () => true)).toEqual({ error: 'stopped' })
})

it('разрешает только доступные станции и однозначные пользовательские имена и псевдонимы', () => {
  const custom: Station = { ...catalog[0], id: 'custom', name: 'Мой жим №2', aliases: ['Зелёный жим'] }
  expect(draft('зелёный жим пятьдесят на пять', [custom])).toMatchObject({ stationId: 'custom', kg: 50, reps: 5 })
  expect(draft('Мой жим №2, 50 на 5', [custom])).toMatchObject({ stationId: 'custom' })
  expect(spokenSet('верхний блок 50 на 10', [custom])).toBeNull()
  expect(spokenSet('зелёный жим 50 на 5', [custom, { ...custom, id: 'another' }])).toBeNull()
  expect(spokenSet('жим от груди 50 на 5', [])).toBeNull()
  for (const name of ['Разминка верхний блок', 'жим от груди дискомфорт']) {
    expect(spokenSet(name + ' 50 на 10', [{ ...custom, name }])).toBeNull()
  }
})

it('сохраняет единицы для проверки по персональной шкале', () => {
  const stations: Station[] = [{ ...catalog[0], stackProfile: { kind: 'matrix240' } }]
  expect(draft('Жим от груди сто двенадцать с половиной фунтов на восемь', stations)).toMatchObject({
    kg: 51.1,
    reps: 8,
  })
  expect(draft('Жим от груди 110 lbs × 9', stations)).toMatchObject({ kg: 50, reps: 9 })
})

it.each([
  '',
  '/start',
  '/status жим от груди 40 на десять',
  'жим от груди /start 40 на 10',
  'удали жим от груди 40 на 10',
  'верхний блок минус пятьдесят на десять',
  'верхний блок -50кг на 10',
  'верхний блок −50 на 10',
  'верхний блок пятьдесят на минус два',
  'жим ногами сто двадцать',
  'жим ногами сто сорок килограмм',
  'жим ногами сто пятьдесят на сто один',
  'верхний блок 50 на 0',
  'верхний блок 50,123 на 10',
  'верхний блок 50 запятая 005 на 10',
  'разминка верхний блок 50 на 10 рабочий подход',
  'верхний блок 50 на 10.5',
  'верхний блок 50 на 10 и 60 на 8',
  'верхний блок 50 на 10, два подхода',
  'верхний блок 50 на 10, жим от груди 40 на 10',
  'верхний блок 50 на 10 рабочий дискомфорт',
  'верхний блок 50 на 10 без дискомфорта',
  'верхний блок 50 на 10 дискомфорт не было',
  'разминка верхний блок 50 на 10 разминка',
  'жим от груди 50 на 10 запас один',
  'жим от груди 50 на 10 не понял',
  'тяга 50×10',
  'жим от груди 50×10' + ' '.repeat(1000),
])('отклоняет команды, неполные, противоречивые и смешанные фразы · %s', (text) => {
  expect(spokenSet(text, catalog)).toBeNull()
})
