import { expect, it, vi } from 'vitest'
import { analyze, questionSchema, type Provider } from '../server/assistant.ts'
import { seed } from '../src/domain/index.ts'
import { emptyDiary } from '../src/state.ts'

const provider: Provider = { baseUrl: 'https://example.invalid/v1', key: 'unit', model: 'test' }
const result = { answer: 'В журнале встречаются подходы до отказа.', sourceSessionIds: ['demo-27'] }

function response(content: unknown) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] })
}

it('requires opt-in and finished sessions, transmits only a bounded extract', async () => {
  const diary = seed()
  const request = vi.fn<typeof fetch>().mockResolvedValue(response(result))
  await expect(analyze(diary, 'Вопрос', provider, request)).rejects.toMatchObject({ status: 403 })
  await expect(analyze({ ...emptyDiary(), aiConsent: true }, 'Вопрос', provider, request)).rejects.toMatchObject({
    status: 422,
  })
  expect(request).not.toHaveBeenCalled()
  diary.aiConsent = true
  const before = structuredClone(diary)
  expect(await analyze(diary, 'Вопрос', provider, request)).toEqual(result)
  const body = String(request.mock.calls[0][1]?.body)
  expect(body).toContain('demo-27')
  expect(body).not.toMatch(/demo-now|demo-0|bodyKg|setups|measurements|fatPct/)
  expect(diary).toEqual(before)
})

it('rejects invented or out-of-context sources, additional fields and numeric recommendations', async () => {
  const diary = { ...seed(), aiConsent: true }
  for (const value of [
    { ...result, sourceSessionIds: ['demo-27', 'missing'] },
    { ...result, sourceSessionIds: ['demo-now'] },
    { ...result, sourceSessionIds: ['demo-0'] },
    { ...result, sourceSessionIds: [] },
    { ...result, mutation: { type: 'log' } },
    { ...result, answer: 'Подними 20 кг.' },
  ]) {
    await expect(analyze(diary, 'Вопрос', provider, async () => response(value))).rejects.toMatchObject({
      status: 502,
    })
  }
})

const review = { sessionId: 'demo-3', focus: 'progress' } as const

it('accepts a specific review or a diary question without accepting client-provided history', () => {
  expect(questionSchema.parse({ text: ' Вопрос ' })).toEqual({ text: 'Вопрос' })
  expect(questionSchema.parse(review)).toEqual(review)
  for (const invalid of [
    { sessionId: 'demo-3' },
    { focus: 'progress', text: 'Вопрос' },
    { ...review, focus: 'write' },
    { ...review, text: ' ' },
    { ...review, sessions: [] },
    { ...review, aiConsent: true },
    { ...review, sessionId: '../outside' },
  ])
    expect(questionSchema.safeParse(invalid).success).toBe(false)
})

it('rejects missing, empty, active or unconsented sessions before a provider request', async () => {
  const diary = seed()
  const request = vi.fn<typeof fetch>()
  await expect(analyze(diary, review, provider, request)).rejects.toMatchObject({ status: 403 })
  diary.aiConsent = true
  diary.sessions[0].sets = []
  for (const sessionId of ['other-user', 'demo-0', 'demo-now']) {
    await expect(analyze(diary, { ...review, sessionId }, provider, request)).rejects.toMatchObject({ status: 422 })
  }
  expect(request).not.toHaveBeenCalled()
})

it('reviews an old workout against earlier matching exercises only and requires a citation for the target', async () => {
  const diary = { ...seed(), aiConsent: true }
  const answer = { answer: 'В тяге верхнего блока нагрузка изменилась.', sourceSessionIds: ['demo-3', 'demo-2'] }
  const request = vi.fn<typeof fetch>().mockResolvedValue(response(answer))
  const query = { ...review, text: 'Как шла тяга?' }
  await expect(analyze(diary, query, provider, request)).resolves.toEqual(answer)
  const payload = JSON.parse(String(request.mock.calls[0][1]?.body))
  const context = JSON.parse(payload.messages[1].content)
  expect(context).toMatchObject(query)
  expect(context.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(['demo-3', 'demo-2', 'demo-0'])
  expect(context.sessions[1].exercises).toHaveLength(1)
  expect(context.sessions[1].exercises[0].key).toBe(context.sessions[0].exercises[1].key)
  expect(payload.messages[1].content).not.toMatch(/bodyKg|setups|measurements|fatPct|aiConsent|demo-now/)
  for (const sourceSessionIds of [['demo-2'], ['demo-3', 'demo-1'], ['demo-3', 'demo-27'], ['demo-3', 'demo-3']]) {
    await expect(
      analyze(diary, review, provider, async () => response({ ...answer, sourceSessionIds })),
    ).rejects.toMatchObject({ status: 502 })
  }
})

it('bounds the extract, uses effective loads including counterweight and keeps early discomfort in the plan', async () => {
  const diary = { ...seed(), aiConsent: true }
  const target = diary.sessions[27]
  const base = { ...target.sets[0], bodyKg: 80, reps: 10, effort: 'work' as const, warmup: false }
  target.sets = [
    { ...base, stationId: 'pulldown', kg: 50, effort: 'pain' },
    ...Array.from({ length: 33 }, (_, i) => ({ ...base, id: 'pulldown-' + i, stationId: 'pulldown', kg: 50 })),
    { ...base, id: 'a', stationId: 'assisted', kg: 30 },
    { ...base, id: 'b', stationId: 'hyper', kg: 5 },
    { ...base, id: 'c', stationId: 'db-press', kg: 22 },
  ]
  const request = vi.fn<typeof fetch>().mockResolvedValue(response(result))
  await analyze(diary, { sessionId: target.id, focus: 'next' }, provider, request)
  const { messages } = JSON.parse(String(request.mock.calls[0][1]?.body))
  const { sessions } = JSON.parse(messages[1].content)
  expect(sessions).toHaveLength(10)
  expect(sessions[0].partial).toBe(true)
  const [pulldown, assisted, hyper, dumbbells] = sessions[0].exercises
  expect(pulldown.sets).toHaveLength(33)
  expect(pulldown.next).toEqual({ replace: true })
  for (const [exercise, loadKg] of [
    [assisted, 50],
    [hyper, 85],
    [dumbbells, 44],
  ]) {
    expect(exercise.sets).toEqual([{ loadKg, reps: 10, effort: 'work' }])
    expect(exercise.next).toEqual({ loadKg, reps: 11 })
  }
})
