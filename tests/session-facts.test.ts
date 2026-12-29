import { afterEach, expect, it, vi } from 'vitest'
import { assistant } from '../server/assistant.ts'
import { providerConfig } from '../server/config.ts'
import { Journal } from '../server/store.ts'
import { emptyDiary } from '../src/state.ts'
import type { Diary, WorkoutSet } from '../src/model.ts'

const target = { sessionId: 'selected', focus: 'summary' } as const
const totals = 'Сколько подходов и какой общий объём в этой тренировке?'
const weight = 'Какой вес и сколько повторов в единственном рабочем подходе?'
const at = Date.UTC(2026, 11, 29, 9)
const set: WorkoutSet = { id: 'one', stationId: 'shoulder-press', kg: 25, reps: 10, effort: 'work', bodyKg: 80, at }
const provider = { baseUrl: 'https://example.invalid', key: 'fake', model: 'fake' }

function diary(...sets: WorkoutSet[]): Diary {
  const session = {
    id: target.sessionId,
    name: 'Верх тела',
    startedAt: at - 10000,
    endedAt: at + 10000,
    stationIds: [...new Set(sets.map((s) => s.stationId))],
    sets,
  }
  const newer = {
    ...session,
    id: 'newer',
    startedAt: at + 100000,
    endedAt: at + 110000,
    sets: [{ ...set, kg: 55, at: at + 105000 }],
  }
  return { ...emptyDiary(), aiConsent: true, aiModel: 'qwen', sessions: [newer, session] }
}

afterEach(() => vi.unstubAllGlobals())

it.each(['qwen', 'auto', 'gigachat'] as const)(
  'использует всю выбранную запись и отвечает без моделей и списаний в режиме %s',
  async (aiModel) => {
    const d = { ...diary(set), aiModel }
    const db = new Journal(':memory:')
    const model = vi.fn()
    const cloud = vi.fn()
    vi.stubGlobal('fetch', cloud)
    const ask = assistant(providerConfig({ CLOUDRU_API_KEY: 'fake', GIGACHAT_DAILY_LIMIT: '1' }), db, model)
    try {
      for (const text of [totals, weight, 'Сколько подходов?', 'Какой общий объем?', totals, weight]) {
        const result = await ask(3, d, { ...target, focus: 'next', text })
        expect(result.provider).toBe('nextpin')
        expect(result.sourceSessionIds).toEqual([target.sessionId])
        expect(result.answer).toContain('1 рабочий подход')
        expect(result.answer).toContain('250 кг')
        expect(result.answer).toContain('Жим от плеч сидя — 25 кг × 10')
        expect(result.answer).not.toMatch(/55 кг|добав|предыдущ/)
      }
      expect(ask.quota(3)).toBe(1)
      expect(cloud).not.toHaveBeenCalled()
      expect(model).not.toHaveBeenCalled()
    } finally {
      db.close()
    }
  },
)

it('проверяет согласие, смену модели и наличие подходов в завершённой тренировке', async () => {
  const d = diary(set)
  const ask = assistant(provider)
  const q = { ...target, text: totals }
  await expect(ask(1, { ...d, aiConsent: false }, q)).rejects.toMatchObject({ status: 403 })
  await expect(ask(1, { ...d, aiModel: 'gigachat' }, { ...q, localOnly: true })).rejects.toMatchObject({ status: 409 })
  await expect(ask(1, d, { ...q, sessionId: 'missing' })).rejects.toMatchObject({ status: 422 })
  await expect(ask(1, diary(), q)).rejects.toMatchObject({ status: 422 })
  delete d.sessions[1].endedAt
  await expect(ask(1, d, q)).rejects.toMatchObject({ status: 422 })
})

async function fact(sets: WorkoutSet[], text = totals) {
  const answer = await assistant(provider)(2, diary(...sets), { ...target, text })
  expect(answer.provider).toBe('nextpin')
  return answer.answer
}

it('считает рабочие подходы за пределами окна модели и отделяет разминку', async () => {
  const warm = { ...set, warmup: true, kg: 15 }
  const answer = await fact([
    warm,
    ...Array.from({ length: 39 }, (_, i) => ({ ...set, id: String(i), kg: i === 0 ? 30 : 25 })),
  ])
  expect(answer).toContain('39 рабочих подходов')
  expect(answer.replace(/\s/g, '')).toContain('9800кг')
  expect(answer).toContain('Разминка — 1 подход')
  const only = await fact([warm])
  expect(only).toContain('0 рабочих подходов')
  expect(only).toContain('0 кг')
  expect(only).not.toContain('150 кг')
  expect(await fact([warm, set], weight)).toContain('25 кг × 10')
  expect(await fact([warm, set], 'Какой вес на разминке?')).toContain('15 кг × 10')
})

it('различает вес на гантель, противовес и фактическую нагрузку', async () => {
  const pair = { ...set, stationId: 'db-press', kg: 12.5 }
  const assisted = { ...set, id: 'two', stationId: 'assisted', kg: 20, reps: 8 }
  const reply = await fact([pair, assisted], 'Какие веса и сколько повторов было по подходам?')
  expect(reply).toContain('2 рабочих подхода')
  expect(reply).toContain('730 кг')
  expect(reply).toContain('Всего рабочих повторов — 18.')
  expect(reply).toContain('12,5 кг на гантель × 10')
  expect(reply).toContain('противовес 20 кг × 8')
  expect(reply).toContain('нагрузка 60 кг')
  const single = await fact([pair, assisted], 'Какой объём в жиме гантелей на скамье?')
  expect(single).toContain('250 кг')
  expect(single).not.toContain('730 кг')
  expect(await fact([set], 'Какой вес в жиме ногами?')).toContain('нет подходов')
})

it('выбирает запрошенный рабочий подход, исключая разминку и сохраняя десятичную запятую', async () => {
  const sets = [
    { ...set, id: 'warm', warmup: true, kg: 10 },
    set,
    { ...set, id: 'last', kg: 27.35, manualWeight: true, reps: 8 },
  ]
  const first = await fact(sets, 'С каким весом я делал первый рабочий подход?')
  expect(first).toContain('25 кг × 10')
  expect(first).not.toContain('27,35 кг × 8')
  const last = await fact(sets, 'Какой вес и сколько повторов было в последнем подходе?')
  expect(last).toContain('27,35 кг × 8')
  expect(last).not.toContain('25 кг × 10')
})

it('сохраняет предупреждение о дискомфорте и считает только записанную нагрузку', async () => {
  const answer = await fact([{ ...set, effort: 'pain' }], 'Не 1000 кг? Какой тоннаж?')
  expect(answer).toContain('250 кг')
  expect(answer).toContain('Отмечен дискомфорт')
  expect(answer).not.toMatch(/1000|добав/)
})

it('находит конкретный подход до сокращения списка, с отдельной нумерацией разминки', async () => {
  const sets = [
    { ...set, id: 'warm', warmup: true, kg: 10 },
    ...Array.from({ length: 15 }, (_, i) => ({ ...set, id: 'set-' + i, kg: 20 + i * 2.5 })),
  ]
  for (const question of [
    'Какой вес в 11-м рабочем подходе?',
    'Покажи подход №11',
    'Какой вес в одиннадцатом подходе?',
  ]) {
    const answer = await fact(sets, question)
    expect(answer).toContain('Подход 11')
    expect(answer).toContain('45 кг × 10')
    expect(answer).not.toContain('первые 10')
    expect(answer).not.toContain('20 кг × 10')
  }
  expect(await fact(sets, 'Вес в пятнадцатом подходе какой?')).toContain('55 кг × 10')
  expect(await fact(sets, 'Какой вес в 1-м разминочном подходе?')).toContain('10 кг × 10')
  for (const n of [0, 16]) {
    const answer = await fact(sets, 'Какой вес в ' + n + '-м подходе?')
    expect(answer).toContain('Подхода с таким номером нет')
    expect(answer).not.toContain('×')
  }
})

it('бесплатный вопрос не вызывает модель даже после восстановления лимита', async () => {
  const db = new Journal(':memory:')
  const cloud = vi.fn()
  const local = vi.fn()
  vi.stubGlobal('fetch', cloud)
  const ask = assistant({ ...provider, limits: { personal: 1, total: 10 } }, db, local)
  const d = { ...diary(set), aiModel: 'gigachat' as const }
  const q = { ...target, factsOnly: true as const }
  try {
    expect((await ask(7, d, { ...q, text: totals })).answer).toContain('250 кг')
    const advice = await ask(7, d, { ...q, text: 'Какой вес брать в следующий раз?' })
    expect(advice.provider).toBe('nextpin')
    expect(advice.answer).toContain('Без ИИ')
    await expect(ask(7, d, q)).rejects.toMatchObject({ status: 422 })
    await expect(ask(7, { ...d, aiConsent: false }, { ...q, text: totals })).rejects.toMatchObject({ status: 403 })
    expect(ask.quota(7)).toBe(1)
    db.reserveAnalysis(7, providerConfig({ CLOUDRU_API_KEY: 'fake', GIGACHAT_DAILY_LIMIT: '1' })!.limits!)
    expect(ask.quota(7)).toBe(0)
    expect((await ask(7, d, { ...q, text: totals })).answer).toContain('250 кг')
    expect(cloud).not.toHaveBeenCalled()
    expect(local).not.toHaveBeenCalled()
  } finally {
    db.close()
  }
})

it('отличает объём от совета на будущее, передаёт вопрос и выбранное упражнение', async () => {
  const local = vi.fn(async (_prompt: string, _grammar: string) => JSON.stringify(['A', 'план', 'цель']))
  const ask = assistant(provider, undefined, local)
  const text = 'Какой вес брать в следующий раз?'
  const answer = await ask(1, diary(set), { ...target, text })
  expect(answer.provider).toBe('qwen')
  expect(local.mock.calls[0][0]).toContain(text)
  expect(local.mock.calls[0][0]).toContain('Жим от плеч сидя')
})

it('различает последнюю тренировку и последний подход за пределами десяти занятий', async () => {
  const d = diary({ ...set, stationId: 'leg-press', kg: 180 })
  const [upper, legs] = d.sessions
  const warmup = {
    ...legs,
    id: 'warm',
    startedAt: at + 20000,
    endedAt: at + 30000,
    sets: [{ ...legs.sets[0], id: 'warm-set', at: at + 25000, kg: 90, warmup: true }],
  }
  d.sessions = [
    ...Array.from({ length: 11 }, (_, i) => ({
      ...upper,
      id: 'upper-' + i,
      startedAt: upper.startedAt + i * 20000,
      endedAt: upper.endedAt! + i * 20000,
      sets: [{ ...upper.sets[0], id: 'set-' + i, at: upper.sets[0].at + i * 20000 }],
    })),
    legs,
    warmup,
    { ...legs, id: 'empty', startedAt: at + 400000, endedAt: at + 410000, sets: [] },
    {
      ...legs,
      id: 'active',
      startedAt: at + 420000,
      endedAt: undefined,
      sets: [{ ...legs.sets[0], id: 'open', kg: 200, at: at + 425000 }],
    },
  ]
  const ask = assistant(provider)
  const latest = await ask(1, d, 'Какой вес в жиме ногами на последней тренировке?')
  expect(latest.sourceSessionIds).toEqual(['upper-10'])
  expect(latest.answer).toContain('нет подходов')
  const work = await ask(1, d, { text: 'Какой вес в последнем рабочем подходе жима ногами?', localOnly: true })
  expect(work.sourceSessionIds).toEqual([legs.id])
  expect(work.answer).toContain('180 кг × 10')
  const warm = await ask(1, d, 'Какой вес в последнем разминочном подходе жима ногами?')
  expect(warm.sourceSessionIds).toEqual(['warm'])
  expect(warm.answer).toContain('90 кг × 10')
})

it('берёт актуальные данные без списаний даже при нулевой квоте и не подставляет чужое упражнение', async () => {
  const d: Diary = { ...diary(set), aiModel: 'gigachat' }
  const db = new Journal(':memory:')
  const cloud = vi.fn()
  vi.stubGlobal('fetch', cloud)
  const limits = { personal: 1, total: 10 }
  const ask = assistant({ ...provider, limits }, db)
  const text = 'Сколько подходов в последней тренировке?'
  try {
    db.reserveAnalysis(1, limits)
    expect(ask.quota(1)).toBe(0)
    await expect(ask(1, { ...d, aiConsent: false }, text)).rejects.toMatchObject({ status: 403 })
    await expect(ask(1, { ...d, sessions: [] }, text)).rejects.toMatchObject({ status: 422 })
    await expect(ask(1, d, 'Какой вес в последнем подходе жима ногами?')).rejects.toMatchObject({ status: 422 })
    expect((await ask(1, d, text)).answer).toContain('550 кг')
    d.sessions[0].sets[0].reps = 11
    expect((await ask(1, d, text)).answer).toContain('605 кг')
    d.sessions.shift()
    expect((await ask(1, d, text)).answer).toContain('250 кг')
    expect(cloud).not.toHaveBeenCalled()
  } finally {
    db.close()
  }
})

it('не путает номер подхода с датой тренировки и сохраняет разбор прогресса за моделью', async () => {
  const d = diary(set)
  d.sessions[0].sets.unshift({ ...set, id: 'first', at: at + 101000 })
  const local = vi.fn(async () => JSON.stringify(['A', 'динамика', 'цель']))
  const ask = assistant(provider, undefined, local)
  const first = await ask(1, d, 'Какой вес в первом подходе последней тренировки?')
  expect(first.answer).toContain('25 кг × 10')
  expect(first.answer).not.toContain('55 кг × 10')
  const review = await ask(1, d, 'Как изменились повторы в последнем подходе?')
  expect(review.provider).toBe('qwen')
  expect(local).toHaveBeenCalledTimes(1)
})
