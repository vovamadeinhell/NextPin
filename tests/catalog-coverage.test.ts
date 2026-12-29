import { expect, it } from 'vitest'
import { spokenCommand, spokenSet } from '../server/voice-parse.ts'
import { matches } from '../server/review-text.ts'
import { catalog, load, platesPerSide, substitutes, weights } from '../src/domain/index.ts'
import { parseSet } from '../src/domain/quickParse.ts'
import { stationKey } from '../src/domain/stationNames.ts'
import { stationAliases } from '../src/domain/stationAliases.ts'
import { stationSchema } from '../src/model.ts'
import { emptyDiary } from '../src/state.ts'

const station = (id: string) => catalog.find((s) => s.id === id)!

it('у каждого названия и синонима ровно один владелец, все станции проходят схему', () => {
  const names = new Map<string, string>()
  const ids = new Set(catalog.map((s) => s.id))
  expect(ids.size).toBe(catalog.length)
  for (const id of Object.keys(stationAliases)) expect(ids.has(id), id).toBe(true)
  for (const s of catalog) {
    expect(stationSchema.safeParse(s).success, s.id).toBe(true)
    for (const name of [s.name, ...s.aliases]) {
      const key = stationKey(name)
      expect(names.get(key), name + ' · ' + s.id).toBeUndefined()
      names.set(key, s.id)
    }
  }
})

it('весь каталог одинаково разбирается из текста и расшифровки голосового сообщения', () => {
  for (const s of catalog) {
    for (const name of [s.name, ...s.aliases]) {
      const kg = / с (?:весом|отягощением|блином)$/u.test(name) ? 10 : s.defaultKg
      const typed = name + ' ' + kg + '×8'
      const spoken = name + ', ' + kg + ' на 8'
      const draft = { stationId: s.id, kg, reps: 8, effort: 'work' }
      expect(parseSet(typed, catalog, 80), typed).toMatchObject({ draft })
      expect(spokenCommand(spoken), spoken).toBeNull()
      const line = spokenSet(spoken, catalog)
      expect(line, spoken).toBeTruthy()
      expect(parseSet(line!, catalog, 80), spoken).toMatchObject({ draft })
    }
  }
}, 30000)

it.each([
  ['жим штанги лёжа 60 кг × 8 раз', 'bench-press', 60],
  ['тяга ТЭ‑грифа 26,25 на 8', 't-bar', 26.25],
  ['подтягивания 8 раз', 'pull-up', 0],
  ['подтягивания без веса на 8', 'pull-up', 0],
  ['подтягивания +12,5 кг × 8', 'pull-up', 12.5],
  ['подтягивания 25 на 8', 'assisted', 25],
  ['брусья плюс 10 на 8', 'parallel-dips', 10],
  ['брусья 8', 'parallel-dips', 0],
  ['брусья 25×8', 'dips', 25],
  ['брусья в гравитроне 20×8', 'dips', 20],
  ['отжимания на брусьях 10×8', 'parallel-dips', 10],
  ['отжимания на 8 повторений', 'push-up', 0],
  ['присед 8', 'air-squat', 0],
  ['присед 60×8', 'squat', 60],
] as const)('текст · %s', (text, stationId, kg) => {
  expect(parseSet(text, catalog, 80)).toMatchObject({ draft: { stationId, kg, reps: 8 } })
  expect(parseSet(text, catalog, 80, (id) => id === stationId)).toMatchObject({ error: 'stopped' })
  expect(
    parseSet(
      text,
      catalog.filter((s) => s.id !== stationId),
      80,
    ),
  ).toHaveProperty('error')
})

it('не превращает пропущенный или противоречивый вес в подход и проверяет личные имена', () => {
  expect(parseSet('подтягивания 8 раз', catalog, 0)).toEqual({ error: 'body' })
  expect(parseSet('жим ногами 45', catalog, 80)).toMatchObject({ error: 'incomplete' })
  for (const line of [
    'отжимания 8 кг',
    'брусья +0×6',
    'отжимания с весом 10',
    'подтягивания без веса 20×8',
    'подтягивания -10×8',
    'жим лежа +60×8',
    'присед со штангой 8 раз',
    'жим лёжа 8',
    'брусья 8 и 10',
  ]) {
    expect(parseSet(line, catalog, 80), line).toHaveProperty('error')
  }
  const duplicate = { ...station('pull-up'), id: 'private', name: 'Брусья', aliases: [] }
  expect(parseSet('брусья 8 раз', [...catalog, duplicate], 80)).toEqual({ error: 'ambiguous' })
  expect(parseSet('разминка отжимания 8 раз, дискомфорт', catalog, 80)).toMatchObject({
    draft: { stationId: 'push-up', warmup: true, effort: 'pain' },
  })
})

it('Т-гриф собирается на одном штыре, а обычная штанга симметрично', () => {
  for (const s of [station('t-bar'), { ...station('t-bar'), id: 'private', templateId: 't-bar' }]) {
    expect(platesPerSide(s, 25)).toEqual([25])
    expect(weights(s, 80)).toContain(26.25)
    expect(platesPerSide(s, 26.25).reduce((a, b) => a + b, 0)).toBe(26.25)
  }
  expect(platesPerSide(station('bench-press'), 60)).toEqual([20])
})

it('не переносит массу тела на незнакомую штангу и предлагает прямую замену с противовесом', () => {
  for (const [id, assisted] of [
    ['pull-up', 'assisted'],
    ['parallel-dips', 'dips'],
    ['push-up', null],
  ] as const) {
    const options = substitutes(emptyDiary(), station(id), 0, 100)
    if (assisted) expect(options[0].station.id).toBe(assisted)
    for (const { station: s, kg } of options) {
      if (!s.equipmentType.startsWith('bodyweight'))
        expect(load(s, kg, 100)).toBeLessThanOrEqual(load(s, s.defaultKg, 100))
    }
  }
})

it('вопрос о весе не выбирает упражнение и различает конкретный вариант жима', () => {
  expect([...matches('С каким весом я делал первый подход?', catalog)]).toEqual([])
  expect([...matches('Какие веса по подходам?', catalog)]).toEqual([])
  expect([...matches('Какой объём в жиме лёжа?', catalog)]).toEqual(['bench-press'])
  expect([...matches('Сколько подходов в жиме штанги лёжа узким хватом?', catalog)]).toEqual(['close-grip'])
})
