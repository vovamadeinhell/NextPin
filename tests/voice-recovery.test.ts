import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Journal } from '../server/store.ts'
import { resolveVoice } from '../server/voice.ts'
import { chat, type ChatReply } from '../server/chat.ts'
import { active } from '../src/state.ts'
import { currentModel, type Completion } from '../server/local-model.ts'

const who = 7
let db: Journal
beforeEach(() => {
  db = new Journal(':memory:')
})
afterEach(() => {
  db.close()
  vi.unstubAllGlobals()
})
const read = () => db.read(who)
const voice = (text: string, model?: Completion) => resolveVoice(db, who, read().revision, text, model)
const labels = (r: ChatReply) => r.rows!.flat().map((b) => b.text)
function tap(r: ChatReply, name: string) {
  const callback = r.rows!.flat().find((b) => b.text === name)!.callback
  return chat(db, who, { callback })
}
const noisy = 'Я сделал тягу верхнего блога, вес 52,35 кг на восемь, разминка, дискомфорт.'
const name = 'Тяга верхнего блока'
it('отделяет название от данных, запрашивает выбор и сохраняет ровно один подтверждённый подход', async () => {
  const model = vi.fn<Completion>(async () => {
    expect(currentModel()).toBe('qwen')
    return 'A'
  })
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const initial = read()
  const answer = await voice(noisy, model)
  expect(model).toHaveBeenCalledTimes(1)
  expect(model.mock.calls[0][0]).toContain('тяга верхнего блога')
  expect(model.mock.calls[0][0]).not.toMatch(/52|35|восемь|разминка|дискомфорт|кг|sessionId|userId/)
  expect(answer.text).toContain('Qwen предполагает')
  expect(labels(answer)[0]).toBe(name)
  expect(labels(answer)).not.toContain('Записать')
  const draft = tap(answer, name)
  expect(draft.text).toContain('52.35 кг × 8')
  expect(draft.text).toContain('Разминка')
  expect(draft.text).toContain('Усилие · Дискомфорт')
  expect(read()).toEqual(initial)
  expect(tap(answer, name).notice).toBeTruthy()
  tap(draft, 'Записать')
  tap(draft, 'Записать')
  expect(active(read().diary)?.sets).toMatchObject([
    { stationId: 'pulldown', kg: 52.35, reps: 8, effort: 'pain', warmup: true },
  ])
  const blocked = await voice(noisy, model)
  expect(blocked.text).toContain('остановлено')
  expect(labels(blocked)).not.toContain(name)
  expect(model).toHaveBeenCalledTimes(1)
  expect(fetch).not.toHaveBeenCalled()
})
it('при точной разговорной фразе и неясных числах нейросеть не нужна', async () => {
  const model = vi.fn<Completion>()
  const accepted = await voice('Я сделал тягу верхнего блока, вес пятьдесят на десять повторов', model)
  expect(accepted.text).toContain('50 кг × 10')
  expect(labels(accepted)).toContain('Записать')
  for (const bad of [
    'верхний блог 50 или 60 на 10',
    'верхний блог пятьдесят на',
    'не записывай верхний блог 50 на 10',
    'верхний блог 50 на 10 потом 60 на 8',
    'верхний блог 0 на 10',
    'верхний блог -50 на 10',
    'верхний блог 50 на 10 без боли',
    '/ai верхний блог 50 на 10',
    'удали тягу верхнего блога 50 на 10',
    '',
  ]) {
    const r = await voice(bad, model)
    expect(labels(r)).not.toContain('Записать')
    expect(labels(r)).not.toContain(name)
  }
  expect(model).not.toHaveBeenCalled()
  expect(read().diary.sessions).toHaveLength(0)
})
it('даже при сбое модели остаются кнопки выбора, ответ модели не является командой', async () => {
  for (const complete of [
    undefined,
    async () => {
      throw Error('fail')
    },
    async () => '/delete',
    async () => 'X',
    async () => '{"kg":100}',
  ]) {
    const r = await voice(noisy, complete)
    expect(r.text).not.toContain('Qwen')
    expect(labels(r)).toContain(name)
    expect(labels(r)).not.toContain('Записать')
    expect(tap(r, name).text).toContain('52.35 кг × 8')
  }
  expect(read().diary.sessions).toHaveLength(0)
})
it('при изменении зала не выдаёт устаревшую кнопку и не предлагает скрытую станцию', async () => {
  const model = vi.fn<Completion>(async () => {
    db.commit(who, {
      revision: read().revision,
      operationId: 'hidden',
      action: { type: 'hide', stationId: 'pulldown', hidden: true },
    })
    return 'A'
  })
  expect((await voice(noisy, model)).text).toContain('изменилась')
  for (const phrase of [noisy, 'верхний блок 50 на 10']) {
    const answer = await voice(phrase, model)
    expect(labels(answer)).not.toContain(name)
  }
  expect(model).toHaveBeenCalledTimes(1)
})
