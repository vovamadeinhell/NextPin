import { expect, it, vi } from 'vitest'
import { chat } from '../server/chat.ts'
import { Journal } from '../server/store.ts'
import { resolveVoice } from '../server/voice.ts'
import { spokenCommand, spokenParts, spokenSet } from '../server/voice-parse.ts'
import { catalog } from '../src/domain/catalog.ts'
import { parseSet } from '../src/domain/quickParse.ts'
import { active } from '../src/state.ts'

it.each([
  ['Я подтянулся десять раз', 'pull-up', 0, 10],
  ['Подтягивания без веса на восемь', 'pull-up', 0, 8],
  ['Сделала семь подтягиваний обратным хватом', 'chin-up', 0, 7],
  ['Подтягивания 0×12', 'pull-up', 0, 12],
  ['Подтянулась с весом пять кило на четыре раза', 'pull-up', 5, 4],
  ['Подтягивания с отягощением двенадцать с половиной на шесть', 'pull-up', 12.5, 6],
  ['Подтягивания сорок на восемь', 'assisted', 40, 8],
  ['Подтягивания с противовесом двадцать килограммов на десять', 'assisted', 20, 10],
  ['Отжался на брусьях двенадцать раз', 'parallel-dips', 0, 12],
  ['Брусья восемь', 'parallel-dips', 0, 8],
  ['Брусья +10×8', 'parallel-dips', 10, 8],
  ['На брусьях плюс десять килограммов на шесть повторений', 'parallel-dips', 10, 6],
  ['Брусья 40 кг × 10', 'dips', 40, 10],
  ['Отжимания на брусьях с противовесом 35 кг на 9', 'dips', 35, 9],
  ['Я отжалась двадцать раз', 'push-up', 0, 20],
  ['Сделал двенадцать отжиманий от пола', 'push-up', 0, 12],
  ['Присел пятнадцать раз', 'air-squat', 0, 15],
  ['Приседания без веса на двадцать', 'air-squat', 0, 20],
  ['Присед 0 на 10', 'air-squat', 0, 10],
  ['Выпады без веса двенадцать раз', 'backward-lunge', 0, 12],
  ['Икры с собственным весом двадцать раз', 'body-calf', 0, 20],
  ['Присед сорок на десять', 'squat', 40, 10],
  ['Я присела со штангой тридцать на пять', 'squat', 30, 5],
  ['Жим штанги лежа шестьдесят на восемь', 'bench-press', 60, 8],
  ['Ржим штанги лёжа 60 килограммов на 8.', 'bench-press', 60, 8],
  ['Режим гантели лёжа по 12 на 8.', 'db-press', 12, 8],
  ['Приседание со штангой 60 на 10.', 'squat', 60, 10],
  ['Жим лёжа узким хватом тридцать на семь', 'close-grip', 30, 7],
  ['Жим гантелей лёжа по двенадцать килограммов на восемь', 'db-press', 12, 8],
  ['Запиши тягу тэ-грифа двадцать пять на десять', 't-bar', 25, 10],
  ['Сделала румынскую тягу сорок на восемь', 'bar-rdl', 40, 8],
  ['Болгарские выпады с гантелями по восемь кг на десять', 'db-bulgarian', 8, 10],
  ['Жим ногами 45 на 10', 'leg-press', 45, 10],
  ['Жим ногами 45, 180 на 10', 'leg-press', 180, 10],
  ['Жим ногами под сорок пять градусов сто восемьдесят на десять', 'leg-press', 180, 10],
] as const)('отличает упражнение, способ нагрузки и повторы · %s', (text, stationId, kg, reps) => {
  expect(spokenCommand(text)).toBeNull()
  const line = spokenSet(text, catalog)
  expect(line).toBeTruthy()
  expect(parseSet(line!, catalog, 80)).toMatchObject({ draft: { stationId, kg, reps } })
})

it('сохраняет разминку и дискомфорт в подходе без дополнительного веса', () => {
  const line = spokenSet('Разминка, отжимания на десять, было больно.', catalog)
  expect(parseSet(line!, catalog, 80)).toMatchObject({
    draft: { stationId: 'push-up', kg: 0, reps: 10, warmup: true, effort: 'pain' },
  })
})

it('не подменяет скрытое упражнение соседним и различает совпадение с личным названием', () => {
  for (const [text, id] of [
    ['Брусья плюс десять на восемь', 'parallel-dips'],
    ['Подтягивания сорок на восемь', 'assisted'],
    ['Присед двенадцать раз', 'air-squat'],
  ]) {
    expect(
      spokenSet(
        text,
        catalog.filter((s) => s.id !== id),
      ),
    ).toBeNull()
    expect(spokenParts(text)).toBeNull()
  }
  const copy = { ...catalog[0], id: 'personal', name: 'Брусья', aliases: [] }
  expect(spokenSet('Брусья восемь раз', [...catalog, copy])).toBeNull()
})

it.each([
  'Не записывай подтягивания десять раз',
  'Подтянулся минус десять на восемь',
  'Подтягивания -10 на 8',
  'Брусья плюс ноль на восемь',
  'Подтягивания десять килограммов',
  'Отжимания без веса десять на восемь',
  'Жим штанги лёжа десять раз',
  'Жим штанги лёжа по двадцать на восемь',
  'Подтянулся десять и отжался двадцать',
  'Подтянулся десять раз без дискомфорта',
  'Отжимания на брусьях восемь или девять',
  'Приседания сто один раз',
  'Отжался десять раз два подхода',
  'Турник с противовесом 30 на 8',
])('не угадывает противоречивые и неполные значения · %s', (text) => {
  expect(spokenSet(text, catalog)).toBeNull()
  expect(spokenParts(text)).toBeNull()
})

it('показывает голосовой черновик с дополнительным весом и записывает его только по кнопке', async () => {
  const db = new Journal(':memory:')
  const user = 33
  try {
    db.commit(user, {
      operationId: 'measure',
      revision: db.read(user).revision,
      action: { type: 'measure', value: { at: Date.now(), bodyKg: 80 } },
    })
    const before = db.read(user)
    const model = vi.fn()
    const draft = await resolveVoice(db, user, before.revision, 'Брусья плюс десять на восемь', model)
    expect(model).not.toHaveBeenCalled()
    expect(db.read(user)).toEqual(before)
    expect(draft.text).toContain('Отжимания на брусьях')
    const callback = draft.rows?.flat().find((button) => button.text === 'Записать')?.callback
    expect(callback).toBeTruthy()
    chat(db, user, { callback: callback! })
    expect(active(db.read(user).diary)?.sets).toMatchObject([
      { stationId: 'parallel-dips', kg: 10, reps: 8, bodyKg: 80 },
    ])
  } finally {
    db.close()
  }
})
