import { afterEach, expect, it, vi } from 'vitest'
import { analyze, assistant } from '../server/assistant.ts'
import { providerConfig } from '../server/config.ts'
import { localReview } from '../server/qwen.ts'
import { Journal } from '../server/store.ts'
import type { Diary, Session, WorkoutSet } from '../src/model.ts'
import { emptyDiary } from '../src/state.ts'

const provider = providerConfig({ CLOUDRU_API_KEY: 'test-secret' })!
const target = 'selected-long-id-1234567'
const previous = 'previous-long-id-1234567'
const request = { sessionId: target, focus: 'summary' } as const
const completion = (answer: string, sourceSessionIds = ['s1']) =>
  Response.json({
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answer, sourceSessionIds }) } }],
  })

function visit(id: string, startedAt: number, rows: [string, number, number][]): Session {
  const sets = rows.map(([stationId, kg, reps], i): WorkoutSet => ({
    id: id + i,
    at: startedAt + i + 1,
    kg,
    reps,
    stationId,
    bodyKg: 80,
    effort: 'work',
  }))
  return {
    id,
    name: 'Личная программа',
    startedAt,
    endedAt: startedAt + 100,
    sets,
    stationIds: [...new Set(sets.map((s) => s.stationId))],
  }
}

function example(): Diary {
  return {
    ...emptyDiary(),
    aiConsent: true,
    aiModel: 'gigachat',
    sessions: [
      visit(previous, 1000, [['chest-press', 22.5, 11]]),
      visit('other', 2000, [['leg-press', 182.5, 10]]),
      visit(target, 3000, [
        ['db-press', 14, 10],
        ['db-press', 16, 8],
        ['db-press', 16, 9],
        ['chest-press', 25, 10],
        ['chest-press', 30, 8],
      ]),
    ],
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each(['summary', 'progress', 'next'] as const)(
  'GigaChat · %s выбирает из рассчитанных выводов и сохраняет источник сравнения',
  async (focus) => {
    const mock = vi.fn<typeof fetch>().mockResolvedValue(completion('A'))
    const result = await analyze(example(), { ...request, focus }, provider, mock)
    const body = JSON.parse(String(mock.mock.calls[0][1]?.body))
    const context = JSON.parse(body.messages[1].content)
    expect(body.response_format.json_schema.schema.properties.answer.enum).toEqual(
      context.choices.map((c: { key: string }) => c.key),
    )
    expect(context.sessionId).toBe('s1')
    expect(context.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(['s1', 's2'])
    expect(JSON.stringify(body)).not.toMatch(
      /selected-long-id|previous-long-id|Личная программа|bodyKg|test-secret|182\.5/,
    )
    expect(result.answer).toBe(context.choices[0].idea)
    expect(result.answer).toContain('Жим от груди сидя')
    expect(result.sourceSessionIds).toEqual([target, previous])
    if (focus === 'next') expect(result.answer).toContain('Ориентир на следующую тренировку — 30 кг × 9')
    else expect(result.answer).toContain('22,5 кг × 11 → 30 кг × 8')
    if (focus === 'progress') {
      expect(context.choices).toHaveLength(2)
      expect(result.answer).toContain('Нагрузка +7,5 кг · Повторы −3')
    }
    expect(mock).toHaveBeenCalledTimes(1)
  },
)

it('«Где прогресс?» сравнивает последние рабочие подходы и не предлагает Qwen упражнение без пары', async () => {
  const choose = vi.fn(async (_prompt: string) => JSON.stringify(['A', 'динамика', 'цель']))
  const d = example()
  const progress = await localReview(d, { ...request, focus: 'progress' }, choose)
  expect(choose.mock.calls[0][0]).not.toContain('Жим гантелей')
  expect(progress.provider).toBe('qwen')
  expect(progress.sourceSessionIds).toEqual([target, previous])
  expect(progress.answer).toContain('Жим от груди сидя')
  expect(progress.answer).toContain('22,5 кг × 11 → 30 кг × 8')
  expect(progress.answer).toContain('Нагрузка +7,5 кг · Повторы −3')
  expect(progress.answer).not.toMatch(/добавить повтор|Сохраните нагрузку|25 кг/)
  const cloud = await analyze(d, { ...request, focus: 'progress' }, provider, async () => completion('A'))
  expect(cloud.answer).toBe(progress.answer)
  d.sessions.shift()
  const missing = await localReview(d, { ...request, focus: 'progress' }, choose)
  expect(missing).toMatchObject({ provider: 'nextpin', sourceSessionIds: [target] })
  expect(missing.answer).toContain('нет предыдущего рабочего подхода')
  expect(choose).toHaveBeenCalledTimes(1)
})

it('десять промежуточных разминок не вытесняют сравнение из разбора Qwen и GigaChat', async () => {
  const d = example()
  for (let i = 0; i < 10; i++) {
    const warm = visit('warm-' + i, 1100 + 100 * i, [['chest-press', 10, 15]])
    warm.sets[0].warmup = true
    d.sessions.push(warm)
  }
  const q = { ...request, focus: 'progress' } as const
  const local = await localReview(d, q, async () => JSON.stringify(['A', 'динамика', 'усилие']))
  const cloud = await analyze(d, q, provider, async () => completion('B'))
  for (const answer of [local, cloud]) {
    expect(answer.sourceSessionIds).toEqual([target, previous])
    expect(answer.answer).toContain('22,5 кг × 11 → 30 кг × 8')
  }
})

it.each([
  ['db-press', 14, 16, '14 кг на гантель × 8 (нагрузка 28 кг)', 'Нагрузка +4 кг'],
  ['assisted', 30, 35, 'противовес 30 кг × 8 (нагрузка 50 кг)', 'Нагрузка −5 кг'],
  ['chest-press', 20, 20, '20 кг × 8', 'Нагрузка без изменений'],
] as const)('для %s считает разницу по фактической нагрузке', async (station, before, after, shown, change) => {
  const d = example()
  d.sessions = [visit(previous, 1000, [[station, before, 8]]), visit(target, 2000, [[station, after, 8]])]
  const result = await localReview(d, { ...request, focus: 'progress' }, async () =>
    JSON.stringify(['A', 'динамика', 'усилие']),
  )
  expect(result.answer).toContain(shown + ' → ')
  expect(result.answer).toContain(change + ' · Повторы без изменений')
})

it('называет вес на гантель, не подменяет данные произвольным ответом или чужой ссылкой', async () => {
  const d = example()
  const result = await analyze(d, request, provider, async () => completion('C'))
  expect(result.answer).toContain('16 кг на гантель × 9 (нагрузка 32 кг)')
  expect(result.sourceSessionIds).toEqual([target])
  for (const idList of [['s1', 's1'], ['s3'], ['s1', 's3'], ['s2']])
    await expect(analyze(d, request, provider, async () => completion('A', idList))).rejects.toMatchObject({
      code: 'invalid',
      rejection: 'sources',
    })
  await expect(analyze(d, request, provider, async () => completion('Придуманный вывод'))).rejects.toMatchObject({
    code: 'invalid',
    rejection: 'choice',
  })
})

it('при дискомфорте за пределом выборки, разминке или отсутствии сравнения не тратит запрос', async () => {
  const cloud = vi.fn()
  vi.stubGlobal('fetch', cloud)
  const db = new Journal(':memory:')
  try {
    const ask = assistant(provider, db)
    const d = example()
    d.sessions = [d.sessions[2]]
    expect((await ask(3, d, { ...request, focus: 'progress' })).provider).toBe('nextpin')
    const session = d.sessions[0]
    session.sets.forEach((set) => {
      set.warmup = true
    })
    expect((await ask(3, d, request)).answer).toContain('только разминка')
    session.sets[0].effort = 'pain'
    session.sets.push(
      ...Array.from({ length: 36 }, (_, i) => ({ ...session.sets[4], id: 'new-' + i, at: 3010 + i, warmup: false })),
    )
    const result = await ask(3, d, request)
    expect(result.answer).toContain('Дискомфорт'.toLowerCase())
    expect(result.answer).not.toContain('добавьте')
    expect(cloud).not.toHaveBeenCalled()
    expect(ask.quota(3)).toBe(10)
  } finally {
    db.close()
  }
})

it('отклоняет непроверенный текст без повтора, расходует одну попытку и пишет только категорию ошибки', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const cloud = vi.fn().mockResolvedValue(completion('секретный ответ 15 кг'))
  const local = vi.fn()
  vi.stubGlobal('fetch', cloud)
  const db = new Journal(':memory:')
  try {
    const ask = assistant(provider, db, local)
    await expect(ask(3, { ...example(), aiModel: 'auto' }, request)).rejects.toMatchObject({ code: 'unsafe' })
    expect(ask.quota(3)).toBe(9)
    expect(cloud).toHaveBeenCalledTimes(1)
    expect(local).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('NextPin AI', expect.objectContaining({ code: 'unsafe', reason: 'weight' }))
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/секретный|test-secret|selected-long|Личная программа/)
  } finally {
    db.close()
  }
})

it('для своего вопроса сохраняет свободный ответ и отличает вовлечение мышц от медицинских советов', async () => {
  const q = { ...request, text: 'Что заметно в жиме?' }
  const valid = 'По записи нельзя судить о вовлечении мышц.'
  const result = await analyze(example(), q, provider, async () => completion(valid))
  expect(result.answer).toBe(valid)
  for (const answer of ['Нужно лечение', 'Начни самолечение', 'Добавь 10', 'https://example.invalid'])
    await expect(analyze(example(), q, provider, async () => completion(answer))).rejects.toMatchObject({
      code: 'unsafe',
    })
})
