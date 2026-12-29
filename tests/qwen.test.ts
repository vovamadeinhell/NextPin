import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { seed } from '../src/domain/seed.ts'
import { assistant, questionSchema } from '../server/assistant.ts'
import { providerConfig } from '../server/config.ts'
import { currentModel, ModelTimeout, qwenConfig, withModel } from '../server/local-model.ts'
import { Journal } from '../server/store.ts'

const provider = providerConfig({
  CLOUDRU_API_KEY: 'fake',
  GIGACHAT_DAILY_LIMIT: '1',
  GIGACHAT_GLOBAL_DAILY_LIMIT: '10',
})!
const diary = { ...seed(), aiConsent: true }
const summary = { sessionId: 'demo-26', focus: 'summary' } as const
const decision = JSON.stringify(['A', 'итог', 'цель'])
const remote = { answer: expect.stringContaining('57,5 кг × 8 → 60 кг × 11'), sourceSessionIds: ['demo-26', 'demo-21'] }
const success = (answer = 'A') =>
  Response.json({
    choices: [
      { finish_reason: 'stop', message: { content: JSON.stringify({ answer, sourceSessionIds: ['demo-26'] }) } },
    ],
  })
let db: Journal
const cloud = vi.fn<typeof fetch>()
const local = vi.fn(async (_prompt: string, _grammar: string) => decision)
beforeEach(() => {
  db = new Journal(':memory:')
  vi.stubGlobal('fetch', cloud)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  db.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  cloud.mockReset()
  local.mockReset()
  vi.useRealTimers()
})
it.each([undefined, 'auto'] as const)(
  'режим %s сначала выбирает GigaChat, после последнего ответа переходит на Qwen',
  async (aiModel) => {
    const profile = aiModel ? { ...diary, aiModel } : diary
    const ask = assistant(provider, db, local)
    cloud.mockResolvedValueOnce(success())
    expect(ask.qwen).toBe(true)
    expect(await ask(3, profile, summary)).toEqual(remote)
    expect(local).not.toHaveBeenCalled()
    const before = structuredClone(profile)
    const review = await ask(3, profile, summary)
    expect(review.provider).toBe('qwen')
    expect(review.answer).toContain('Жим от груди')
    expect(review.sourceSessionIds).toEqual(['demo-26', 'demo-21'])
    expect(profile).toEqual(before)
    expect(ask.quota(3)).toBe(0)
    expect(ask.quota(7)).toBe(1)
    expect(cloud).toHaveBeenCalledTimes(1)
    expect(local).toHaveBeenCalledTimes(1)
    expect(local.mock.calls[0][0]).not.toMatch(/demo-|fake|measurements|bodyKg|aiConsent/)
  },
)
it('только GigaChat не переключается на Qwen ни при сбое облака, ни при исчерпании лимита', async () => {
  const profile = { ...diary, aiModel: 'gigachat' as const }
  const ask = assistant(provider, db, local)
  cloud.mockResolvedValueOnce(new Response(null, { status: 503 }))
  await expect(ask(1, profile, summary)).rejects.toMatchObject({ code: 'provider' })
  expect(ask.quota(1)).toBe(0)
  await expect(ask(1, profile, summary)).rejects.toMatchObject({ code: 'quota' })
  expect(cloud).toHaveBeenCalledTimes(1)
  expect(local).not.toHaveBeenCalled()
})
it('возвращает приоритет GigaChat в Авто, как только ручной запрос подтвердил восстановление облака', async () => {
  const ask = assistant(provider, db, local)
  cloud
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(success())
    .mockResolvedValueOnce(success())
  await expect(ask(1, diary, summary)).resolves.toMatchObject({ provider: 'qwen' })
  await expect(ask(2, { ...diary, aiModel: 'gigachat' }, summary)).resolves.toEqual(remote)
  await expect(ask(3, { ...diary, aiModel: 'auto' }, summary)).resolves.toEqual(remote)
  expect(local).toHaveBeenCalledTimes(1)
})
it('только Qwen сохраняет облачный лимит и не отправляет данные в облако при недоступности модели', async () => {
  const profile = { ...diary, aiModel: 'qwen' as const }
  const ask = assistant(provider, db, local)
  await expect(ask(1, profile, summary)).resolves.toMatchObject({ provider: 'qwen' })
  await expect(assistant(provider, db)(1, profile, summary)).rejects.toMatchObject({ code: 'localUnavailable' })
  expect(ask.quota(1)).toBe(1)
  expect(local).toHaveBeenCalledTimes(1)
  expect(cloud).not.toHaveBeenCalled()
})
it('после переключения на GigaChat отклоняет старый локальный запрос до отправки данных', async () => {
  const ask = assistant(provider, db, local)
  await expect(ask(1, { ...diary, aiModel: 'gigachat' }, { ...summary, localOnly: true })).rejects.toMatchObject({
    status: 409,
    code: 'modelChanged',
  })
  expect(ask.quota(1)).toBe(1)
  expect(local).not.toHaveBeenCalled()
  expect(cloud).not.toHaveBeenCalled()
})
it.each(['auto', 'gigachat', 'qwen'] as const)(
  'сохранённый режим %s не заменяет согласие на анализ дневника',
  async (aiModel) => {
    const ask = assistant(provider, db, local)
    await expect(ask(1, { ...diary, aiConsent: false, aiModel }, summary)).rejects.toMatchObject({ status: 403 })
    expect(ask.quota(1)).toBe(1)
    expect(cloud).not.toHaveBeenCalled()
    expect(local).not.toHaveBeenCalled()
  },
)
it('локальный выбор не уходит в облако даже при обновлённой квоте или отключённом резерве', async () => {
  const task = { ...summary, localOnly: true as const }
  const ask = assistant(provider, db, local)
  await expect(ask(1, diary, task)).resolves.toMatchObject({ provider: 'qwen' })
  expect(ask.quota(1)).toBe(1)
  await expect(assistant(provider, db)(1, diary, task)).rejects.toMatchObject({ code: 'localUnavailable' })
  expect(cloud).not.toHaveBeenCalled()
  expect(questionSchema.safeParse({ ...summary, localOnly: 'yes' }).success).toBe(false)
})
it.each([429, 503, 504, 402])('при HTTP %i переключается и даёт облаку минуту на восстановление', async (status) => {
  vi.useFakeTimers()
  const profile = { ...diary, aiModel: 'auto' as const }
  const ask = assistant(provider, db, local)
  cloud.mockResolvedValueOnce(new Response('do-not-log', { status })).mockResolvedValueOnce(success())
  await expect(ask(1, profile, summary)).resolves.toMatchObject({ provider: 'qwen' })
  await expect(ask(2, profile, summary)).resolves.toMatchObject({ provider: 'qwen' })
  expect(ask.quota(2)).toBe(1)
  vi.advanceTimersByTime(61_000)
  await expect(ask(2, profile, summary)).resolves.toEqual(remote)
  expect(cloud).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toMatch(/do-not-log|fake|demo-/)
})
it('при проблемах сети отвечает по подходящему упражнению, подставляет только проверенные ссылки', async () => {
  cloud.mockRejectedValueOnce(Error('offline'))
  local.mockResolvedValueOnce(JSON.stringify(['A', 'динамика', 'усилие']))
  const result = await assistant(provider, db, local)(1, diary, 'Как изменились повторы в тяге верхнего блока?')
  expect(result).toMatchObject({ provider: 'qwen', sourceSessionIds: ['demo-26', 'demo-25'] })
  expect(result.answer).toContain('Тяга верхнего блока')
  expect(local.mock.calls[0][0]).not.toContain('Жим от груди')
})
it('не обходит согласие, проверку отказа, завершённой тренировки или фильтр ответов', async () => {
  const ask = assistant(provider, db, local)
  await expect(ask(1, { ...diary, aiConsent: false }, { ...summary, localOnly: true })).rejects.toMatchObject({
    status: 403,
  })
  await expect(ask(1, diary, { ...summary, sessionId: 'demo-now', localOnly: true })).rejects.toMatchObject({
    status: 422,
  })
  await expect(ask(1, diary, { ...summary, sessionId: 'another', localOnly: true })).rejects.toMatchObject({
    status: 422,
  })
  expect(cloud).not.toHaveBeenCalled()
  cloud.mockResolvedValueOnce(
    Response.json({
      choices: [
        {
          finish_reason: 'stop',
          message: { content: JSON.stringify({ sourceSessionIds: ['demo-26'], answer: 'Подними 50 кг' }) },
        },
      ],
    }),
  )
  await expect(ask(1, diary, summary)).rejects.toMatchObject({ code: 'unsafe' })
  expect(local).not.toHaveBeenCalled()
})
it('отклоняет выдуманные выводы, неизвестные ключи и не разглашает текст процесса', async () => {
  local.mockResolvedValueOnce('{"key":"X","topic":"итог","detail":"цель"}').mockRejectedValueOnce(Error('private'))
  const ask = assistant(provider, db, local)
  for (const code of ['localInvalid', 'localUnavailable'])
    await expect(ask(1, diary, { ...summary, localOnly: true })).rejects.toMatchObject({ code })
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('private')
})

it('сообщает время до повтора после пятой попытки, но продолжает считать факты', async () => {
  vi.useFakeTimers()
  const ask = assistant(provider, db, local)
  const task = { ...summary, localOnly: true as const }
  for (let i = 0; i < 4; i++) await ask(1, diary, task)
  vi.advanceTimersByTime(41_300)
  local.mockRejectedValueOnce(new ModelTimeout())
  await expect(ask(1, diary, task)).rejects.toMatchObject({ code: 'localTimeout', retryAfterSeconds: 19 })
  await expect(ask(1, diary, task)).rejects.toMatchObject({ status: 429, retryAfterSeconds: 19 })
  await expect(ask(1, diary, { ...task, text: 'Сколько подходов?' })).resolves.toMatchObject({ provider: 'nextpin' })
  expect(local).toHaveBeenCalledTimes(5)
  await expect(ask(2, diary, task)).resolves.toMatchObject({ provider: 'qwen' })
  vi.advanceTimersByTime(18_700)
  await expect(ask(1, diary, task)).resolves.toMatchObject({ provider: 'qwen' })
  expect(cloud).not.toHaveBeenCalled()
})

it('считает обращение в облако с переключением на Qwen одной попыткой, пропускает занятый процесс', async () => {
  const ask = assistant(provider, db, local)
  const task = { ...summary, localOnly: true as const }
  cloud.mockResolvedValueOnce(new Response(null, { status: 503 }))
  await expect(ask(1, diary, summary)).resolves.toMatchObject({ provider: 'qwen' })
  await withModel('voice', async () => {
    await expect(ask(1, diary, task)).rejects.toMatchObject({ code: 'localBusy' })
  })
  for (let i = 0; i < 4; i++) await ask(1, diary, task)
  await expect(ask(1, diary, task)).rejects.toMatchObject({ status: 429 })
  expect(cloud).toHaveBeenCalledTimes(1)
  expect(local).toHaveBeenCalledTimes(5)
})
it('на разминке и при дискомфорте отвечает NextPin без советов модели об увеличении нагрузки', async () => {
  const ask = assistant(provider, db, local)
  const d = structuredClone(diary)
  const s = d.sessions.find((s) => s.id === summary.sessionId)!
  for (const set of s.sets) set.warmup = true
  const task = { ...summary, localOnly: true as const }
  expect((await ask(1, d, task)).answer).toContain('только разминка')
  s.sets[0].effort = 'pain'
  const result = await ask(1, d, task)
  expect(result.provider).toBe('nextpin')
  expect(result.answer).toContain('Выберите замену')
  expect(local).not.toHaveBeenCalled()
})
it('распознавание речи и Qwen не занимают память одновременно, после освобождения работают', async () => {
  const ask = assistant(provider, db, local)
  const task = { ...summary, localOnly: true as const }
  await withModel('voice', async () => {
    await expect(ask(1, diary, task)).rejects.toMatchObject({ code: 'localBusy' })
    expect(local).not.toHaveBeenCalled()
  })
  await expect(ask(1, diary, task)).resolves.toMatchObject({ provider: 'qwen' })
  expect(currentModel()).toBeUndefined()
})
it('не включает резерв при нехватке памяти, выключенной опции или отсутствии файлов', () => {
  expect(qwenConfig({ QWEN_DIR: 'output' }, 512 * 1024 ** 2)).toBeUndefined()
  expect(qwenConfig({ QWEN_DIR: 'output', QWEN_ENABLED: '0' })).toBeUndefined()
  expect(qwenConfig({ QWEN_DIR: 'missing' })).toBeUndefined()
  expect(assistant(undefined, db, local).qwen).toBe(false)
})

it.each([
  { mode: 'auto', source: 'Qwen' },
  { mode: 'gigachat', source: 'GigaChat' },
  { mode: 'qwen', source: 'Qwen' },
] as const)('учитывает режим $mode в /status и /ai', async ({ mode, source }) => {
  const { pollTelegram } = await import('../server/telegram.ts')
  const bot = new Journal(':memory:', () => structuredClone(diary))
  const ask = assistant(provider, bot, local)
  if (mode === 'auto') bot.reserveAnalysis(17, provider.limits!)
  else
    bot.commit(17, {
      revision: bot.read(17).revision,
      operationId: 'preference',
      action: { type: 'aiModel', value: mode },
    })
  const stop = new AbortController()
  const chat = { id: 17, type: 'private' },
    from = { id: 17, is_bot: false }
  const updates = ['/status', '/ai Разбери тренировку'].map((text, i) => ({
    update_id: i + 1,
    message: { from, chat, text },
  }))
  const texts: string[] = []
  const timer = setTimeout(() => stop.abort(), 1500)
  cloud.mockImplementation(async (url, init) => {
    if (String(url) === provider.baseUrl + '/chat/completions') return success('Ответ по дневнику.')
    const method = String(url).split('/').at(-1)
    const body = JSON.parse(String(init?.body))
    if (method === 'sendMessage') {
      texts.push(body.text)
      if (texts.length === 2) stop.abort()
    }
    if (method === 'getUpdates' && body.offset && !stop.signal.aborted)
      await new Promise((resolve) => stop.signal.addEventListener('abort', resolve, { once: true }))
    return Response.json({ ok: true, result: method === 'getUpdates' ? (body.offset ? [] : updates) : true })
  })
  try {
    await pollTelegram(bot, { token: '123:fake', url: 'https://example.invalid/' }, ask, stop.signal)
    if (mode === 'auto') {
      expect(texts[0]).toContain('сегодня — 0')
      expect(texts[0]).toContain('ответит Qwen')
    } else expect(texts[0]).toContain('Только ' + source)
    expect(texts[1]).toContain('Ответ от ' + source)
    expect(local).toHaveBeenCalledTimes(mode === 'gigachat' ? 0 : 1)
    const external = cloud.mock.calls.filter(([url]) => !String(url).startsWith('https://api.telegram.org/'))
    expect(external).toHaveLength(mode === 'gigachat' ? 1 : 0)
    expect(ask.quota(17)).toBe(mode === 'qwen' ? 1 : 0)
  } finally {
    clearTimeout(timer)
    bot.close()
  }
})
