import { expect, it } from 'vitest'
import { spokenSet } from '../server/voice-parse.ts'
import { catalog } from '../src/domain/catalog.ts'
import { parseSet } from '../src/domain/quickParse.ts'
import { stationSchema } from '../src/model.ts'

it.each([
  ['бабочка', 'fly'],
  ['ПЕК-ДЕК', 'fly'],
  ['пек‑дек', 'fly'],
  ['Пек дек', 'fly'],
  ['пекдек', 'fly'],
  ['пэк-дэк', 'fly'],
  ['pec deck', 'fly'],
  ['Сведение рук перед собой', 'fly'],
  ['Обратная бабочка', 'reverse-fly'],
  ['кроссовер', 'crossover'],
])('текст и расшифровка голоса выбирают одну станцию по названию «%s»', (name, stationId) => {
  const text = parseSet(name + ' 30×10', catalog, 0)
  expect(text).toMatchObject({ draft: { stationId, kg: 30, reps: 10 } })
  const spoken = spokenSet(name + ', тридцать на десять', catalog)
  expect(parseSet(spoken!, catalog, 0)).toEqual(text)
})

it('псевдоним сохраняет ограничения зала, дискомфорт и проверку совпадающих имён', () => {
  const fly = stationSchema.parse(catalog.find((s) => s.id === 'fly'))
  const hidden = catalog.filter((s) => s.id !== fly.id)
  const duplicate = [...catalog, { ...fly, id: 'custom', name: 'Пек-дек', aliases: [] }]
  const text = 'Пек-дек 30 на 10'
  expect(parseSet(text, hidden, 0)).toEqual({ error: 'unknown' })
  expect(spokenSet(text, hidden)).toBeNull()
  expect(parseSet(text, catalog, 0, (id) => id === fly.id)).toEqual({ error: 'stopped' })
  expect(parseSet(text, duplicate, 0)).toEqual({ error: 'ambiguous' })
  expect(spokenSet(text, duplicate)).toBeNull()
})
