import { expect, it, vi } from 'vitest'
import { analyze, assistant } from '../server/assistant.ts'
import { providerConfig } from '../server/config.ts'
import { Journal } from '../server/store.ts'
import { pollTelegram } from '../server/telegram.ts'
import { seed } from '../src/domain/index.ts'

const provider = providerConfig({
  CLOUDRU_API_KEY: 'never-log-this',
  GIGACHAT_DAILY_LIMIT: '2',
  GIGACHAT_GLOBAL_DAILY_LIMIT: '3',
})!
const diary = { ...seed(), aiConsent: true }
const question = { sessionId: 'demo-27', focus: 'summary' } as const
const response = (id: string, answer = 'Удачный подход.') =>
  Response.json({
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ sourceSessionIds: [id], answer }) } }],
  })

it('сокращает длинные идентификаторы и возвращает только проверенную ссылку на занятие', async () => {
  const d = structuredClone(diary)
  const real = '6dbc134f-9519-4276-8948-9ed785049fc7'
  d.sessions[27].id = real
  const ask = { ...question, sessionId: real, text: 'Что получилось лучше всего?' }
  const request = vi.fn<typeof fetch>().mockResolvedValue(response('s1'))
  expect(await analyze(d, ask, provider, request)).toMatchObject({ sourceSessionIds: [real] })
  const body = JSON.parse(String(request.mock.calls[0][1]?.body))
  expect(body.max_tokens).toBe(640)
  expect(JSON.stringify(body)).not.toContain(real)
  expect(body.response_format.json_schema.schema.properties.sourceSessionIds.items.enum[0]).toBe('s1')
  expect(JSON.parse(body.messages[1].content)).toMatchObject({ sessionId: 's1' })
  for (const id of [real, 's2', 's11'])
    await expect(analyze(d, ask, provider, async () => response(id))).rejects.toMatchObject({ code: 'invalid' })
})

it.each([
  [401, 'access'],
  [403, 'access'],
  [404, 'configuration'],
  [429, 'providerLimit'],
  [503, 'provider'],
  [504, 'timeout'],
] as const)('распознаёт HTTP %i без текста внешнего сервиса', async (status, code) => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('secret-from-provider', { status }))
  await expect(analyze(diary, question, provider, request)).rejects.toMatchObject({
    code,
    providerStatus: status,
    message: expect.not.stringContaining('secret'),
  })
  expect(request).toHaveBeenCalledTimes(1)
})

it.each(['headers', 'body'])('ждёт больше 20 с и отличает таймаут %s от ошибки проверки', async (stage) => {
  const ctrl = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(ctrl.signal)
  const request = vi.fn<typeof fetch>(async (_, opts) => {
    const wait = () =>
      new Promise<never>((_, reject) => opts!.signal!.addEventListener('abort', () => reject(new TypeError('aborted'))))
    if (stage === 'headers') return wait()
    const res = new Response()
    res.text = wait
    return res
  })
  try {
    const result = analyze(diary, question, provider, request)
    await Promise.resolve()
    await Promise.resolve()
    expect(timeout).toHaveBeenCalledWith(45000)
    ctrl.abort()
    await expect(result).rejects.toMatchObject({ status: 504, code: 'timeout' })
    expect(request).toHaveBeenCalledTimes(1)
  } finally {
    timeout.mockRestore()
  }
})

it('разделяет сбой сети, JSON и фильтр рекомендаций', async () => {
  await expect(
    analyze(diary, question, provider, async () => {
      throw new TypeError('fetch failed')
    }),
  ).rejects.toMatchObject({ code: 'network' })
  await expect(analyze(diary, question, provider, async () => new Response('not JSON'))).rejects.toMatchObject({
    code: 'invalid',
  })
  await expect(
    analyze(diary, question, provider, async () => response('demo-27', 'Добавь 15 кг')),
  ).rejects.toMatchObject({ code: 'unsafe' })
})

it('показывает остаток без списания, применяет общий лимит и не пишет секреты в лог', async () => {
  const db = new Journal(':memory:')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('private data', { status: 503 }))
  vi.stubGlobal('fetch', fetcher)
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-12-27T23:50:00Z'))
    const ask = assistant(provider, db)
    expect(ask.quota(1)).toBe(2)
    for (const user of [1, 1, 2])
      await expect(ask(user, diary, 'private question')).rejects.toMatchObject({ code: 'provider' })
    expect(ask.quota(1)).toBe(0)
    expect(ask.quota(2)).toBe(0)
    await expect(ask(3, diary, question)).rejects.toMatchObject({ code: 'quota' })
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/never-log-this|private|demo-27/)
    vi.setSystemTime(new Date('2026-12-28T00:00:00Z'))
    expect(ask.quota(1)).toBe(2)
  } finally {
    db.close()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    warn.mockRestore()
  }
})

it('пока готовится /ai, /status показывает остаток, а кнопки работают', async () => {
  const db = new Journal(':memory:', () => diary)
  const stop = new AbortController()
  const from = { id: 77, is_bot: false }
  const chat = { type: 'private', id: 77 }
  const updates = [
    { update_id: 1, message: { from, chat, text: '/ai Проверь журнал' } },
    { update_id: 2, message: { from, chat, text: '/status' } },
    { update_id: 3, callback_query: { from, message: { chat, message_id: 2 }, id: 'click', data: 'np:choose' } },
  ]
  const messages: string[] = []
  let release!: (res: Response) => void
  const delayed = new Promise<Response>((resolve) => {
    release = resolve
  })
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).includes('cloud.ru')) return delayed
      const method = String(url).split('/').at(-1)!
      const payload = JSON.parse(String(init?.body))
      if (method === 'getUpdates') {
        if (payload.offset) {
          await new Promise((r) => setTimeout(r, 10))
          stop.abort()
        }
        return Response.json({ ok: true, result: payload.offset ? [] : updates })
      }
      if (method === 'sendMessage' || method === 'editMessageText') messages.push(payload.text)
      if (method === 'editMessageText') release(response('demo-27'))
      return Response.json({ ok: true, result: true })
    }),
  )
  try {
    await pollTelegram(db, { url: 'https://example.invalid/', token: '123:test' }, assistant(provider, db), stop.signal)
    expect(messages[0]).toContain('на сегодня — 1')
    expect(messages[1]).toContain('группу мышц')
    expect(messages[2]).toContain('Удачный подход')
  } finally {
    db.close()
    vi.unstubAllGlobals()
  }
})
