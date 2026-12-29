import { afterEach, expect, it, vi } from 'vitest'
import { productionConfig, providerConfig } from '../server/config.ts'
import { assistant } from '../server/assistant.ts'
import { Journal } from '../server/store.ts'
import { seed } from '../src/domain/index.ts'
import { emptyDiary } from '../src/state.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const env = { CLOUDRU_API_KEY: 'example-secret' }

it('uses the BotHost automatic HTTPS domain and accepts an explicit Mini App URL', () => {
  const host = { BOT_TOKEN: '123:test', DOMAIN: 'next-pin.bothost.tech' }
  expect(productionConfig(host)).toEqual({ token: host.BOT_TOKEN, url: 'https://next-pin.bothost.tech/' })
  expect(productionConfig({ ...host, DOMAIN: 'https://next-pin.bothost.tech' })).toEqual(productionConfig(host))
  expect(productionConfig({ ...host, MINI_APP_URL: 'https://app.example.org/' }).url).toBe('https://app.example.org/')
  for (const DOMAIN of ['http://example.org', 'invalid.domain/path', 'user@example.com', 'example.org/#a', '']) {
    expect(() => productionConfig({ ...host, DOMAIN })).toThrow()
  }
})

it('accepts one Cloud.ru service credential, rejects unsafe or mixed configuration', () => {
  expect(providerConfig({})).toBeUndefined()
  expect(providerConfig(env)).toMatchObject({
    limits: { personal: 10, total: 100 },
    model: 'GigaChat/GigaChat-4-708B-A41',
  })
  for (const other of [
    { AI_BASE_URL: 'https://other.invalid' },
    { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    { CLOUDRU_API_KEY: 'Bearer invalid' },
    { CLOUDRU_API_KEY: Buffer.from('12345678-1234-4321-aaaa-012345678901:foo').toString('base64') },
    { GIGACHAT_DAILY_LIMIT: '0' },
    { GIGACHAT_GLOBAL_DAILY_LIMIT: 'not a number' },
  ]) {
    expect(() => providerConfig({ ...env, ...other })).toThrow()
  }
})

it('requires consent and completed sets before charging, uses Cloud.ru strictly, shares persistent quotas', async () => {
  const db = new Journal(':memory:')
  const provider = providerConfig({ ...env, GIGACHAT_DAILY_LIMIT: '1', GIGACHAT_GLOBAL_DAILY_LIMIT: '2' })
  const request = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', request)
  try {
    const ask = assistant(provider, db)
    const diary = { ...seed(), aiConsent: true }
    expect(ask.service).toBe('gigachat')
    await expect(ask(1, seed(), 'Вопрос')).rejects.toMatchObject({ status: 403 })
    await expect(ask(1, { ...emptyDiary(), aiConsent: true }, 'Вопрос')).rejects.toMatchObject({ status: 422 })
    expect(request).not.toHaveBeenCalled()
    const result = { answer: 'В дневнике есть тренировки.', sourceSessionIds: ['demo-27'] }
    request.mockResolvedValueOnce(
      Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] }),
    )
    await expect(ask(1, diary, 'Проверь дневник')).resolves.toEqual(result)
    const [url, options] = request.mock.calls[0]
    expect(url).toBe('https://foundation-models.api.cloud.ru/v1/chat/completions')
    expect(options).toMatchObject({
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer example-secret' },
    })
    expect(JSON.parse(String(options?.body))).toMatchObject({
      model: 'GigaChat/GigaChat-4-708B-A41',
      response_format: {
        type: 'json_schema',
        json_schema: { strict: true, schema: { required: ['answer', 'sourceSessionIds'] } },
      },
    })
    expect(String(options?.body)).not.toMatch(/example-secret|measurements|bodyKg|aiConsent/)
    const again = assistant(provider, db)
    await expect(again(1, diary, 'Вопрос')).rejects.toMatchObject({ status: 429 })
    request.mockResolvedValueOnce(new Response(null, { status: 503 }))
    await expect(again(2, diary, 'Вопрос')).rejects.toMatchObject({ status: 502 })
    await expect(again(3, diary, 'Вопрос')).rejects.toMatchObject({ status: 429 })
    expect(request).toHaveBeenCalledTimes(2)
  } finally {
    db.close()
  }
})

it('resets the quotas at UTC midnight and keeps the aggregate when a user deletes a profile', () => {
  vi.useFakeTimers()
  const db = new Journal(':memory:')
  try {
    const limits = { personal: 1, total: 1 }
    vi.setSystemTime(new Date('2026-12-27T23:59:59Z'))
    expect(db.reserveAnalysis(7, limits)).toBe(true)
    db.deleteProfile(7, db.read(7).revision)
    expect(db.reserveAnalysis(8, limits)).toBe(false)
    vi.setSystemTime(new Date('2026-12-28T00:00:00Z'))
    expect(db.reserveAnalysis(7, limits)).toBe(true)
  } finally {
    db.close()
  }
})
