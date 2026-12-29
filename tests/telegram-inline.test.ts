import { expect, it, vi } from 'vitest'
import { assistant } from '../server/assistant.ts'
import * as flow from '../server/chat.ts'
import { Journal } from '../server/store.ts'
import { pollTelegram } from '../server/telegram.ts'

const config = { token: '123:test', url: 'https://example.invalid/' }
const from = { id: 77, is_bot: false }
const chat = { type: 'private', id: from.id }
const start = { update_id: 1, message: { chat, from, text: '/start' } }
function tap(data: string, message_id?: number) {
  return { update_id: 2, callback_query: { id: 'tap', data, from, message: { chat, message_id } } }
}

async function deliver(updates: object[], editError?: { status: number; description: string }) {
  const db = new Journal(':memory:')
  const stop = new AbortController()
  const calls: { method: string; payload: Record<string, unknown> }[] = []
  const ask = assistant({ model: 'test', baseUrl: config.url, key: 'test' })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const render = vi.spyOn(flow, 'chat').mockImplementation((_, __, input) => {
    if ('text' in input) {
      return { text: 'NextPin', rows: [[{ text: 'Выбрать', callback: 'np:select' }]], showApp: true }
    }
    if (input.callback === 'np:repeat') return { text: 'Черновик устарел', notice: 'Уже записано' }
    if (input.callback === 'np:error') throw new Error('Test failure')
    return {
      text: 'Вес',
      rows: [
        [
          { text: '−', callback: 'np:down' },
          { text: '+', callback: 'np:up' },
        ],
      ],
    }
  })
  vi.stubEnv('TINYASR_ENABLED', '0')
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url, init) => {
      const method = String(url).split('/').at(-1)!
      const payload = JSON.parse(String(init?.body))
      if (method === 'getUpdates') {
        if (payload.offset) stop.abort()
        return Response.json({ ok: true, result: payload.offset ? [] : updates })
      }
      calls.push({ method, payload })
      if (method === 'editMessageText' && editError) {
        return Response.json({ ok: false, description: editError.description }, { status: editError.status })
      }
      return Response.json({ ok: true, result: true })
    }),
  )
  try {
    await pollTelegram(db, config, ask, stop.signal)
    return { calls: calls.slice(2), warnings: warn.mock.calls.length, renders: render.mock.calls.length }
  } finally {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    render.mockRestore()
    warn.mockRestore()
    db.close()
  }
}

it('показывает приложение на старте и обновляет кнопки в исходном сообщении без подсказок про ИИ', async () => {
  const { calls, warnings } = await deliver([start, tap('np:select', 42)])
  expect(warnings).toBe(0)
  expect(calls.map((call) => call.method)).toEqual(['sendMessage', 'answerCallbackQuery', 'editMessageText'])
  expect(calls[0].payload).toMatchObject({
    text: 'NextPin',
    reply_markup: {
      inline_keyboard: [
        [{ text: 'Выбрать', callback_data: 'np:select' }],
        [{ text: 'Открыть NextPin', web_app: { url: config.url } }],
      ],
    },
  })
  expect(calls[1].payload).toEqual({ callback_query_id: 'tap' })
  expect(calls[2].payload).toMatchObject({
    chat_id: from.id,
    message_id: 42,
    text: 'Вес',
    reply_markup: {
      inline_keyboard: [
        [
          { text: '−', callback_data: 'np:down' },
          { text: '+', callback_data: 'np:up' },
        ],
      ],
    },
  })
})

it.each(['message to edit not found', "message can't be edited"])(
  'восстанавливает карточку один раз при %s',
  async (reason) => {
    const { calls, renders, warnings } = await deliver([tap('np:select', 42)], {
      status: 400,
      description: 'Bad Request: ' + reason,
    })
    expect(calls.map((call) => call.method)).toEqual(['answerCallbackQuery', 'editMessageText', 'sendMessage'])
    expect(renders).toBe(1)
    expect(warnings).toBe(0)
    expect(calls[1].payload).toEqual({ ...calls[2].payload, message_id: 42 })
    expect(calls[2].payload).not.toHaveProperty('message_id')
  },
)

it.each([
  [400, 'Bad Request: message is not modified', 0],
  [502, 'Bad Gateway', 1],
] as const)('не дублирует сообщение при %s %s', async (status, description, expectedWarnings) => {
  const { calls, warnings } = await deliver([tap('np:select', 42)], { status, description })
  expect(calls.map((call) => call.method)).toEqual(['answerCallbackQuery', 'editMessageText'])
  expect(warnings).toBe(expectedWarnings)
})

it('не редактирует текстовые черновики и сообщения без номера', async () => {
  for (const update of [tap('save:legacy:0', 42), tap('np:select')]) {
    const { calls } = await deliver([update])
    expect(calls.map((call) => call.method)).toEqual(['answerCallbackQuery', 'sendMessage'])
  }
})

it('показывает уведомление о повторном нажатии, сохраняя актуальную карточку', async () => {
  const { calls, warnings } = await deliver([tap('np:repeat', 42)])
  expect(calls).toEqual([
    { method: 'answerCallbackQuery', payload: { callback_query_id: 'tap', text: 'Уже записано' } },
  ])
  expect(warnings).toBe(0)
})

it('подтверждает нажатие даже при ошибке обработки', async () => {
  const { calls, warnings } = await deliver([tap('np:error', 42)])
  expect(calls).toEqual([{ method: 'answerCallbackQuery', payload: { callback_query_id: 'tap' } }])
  expect(warnings).toBe(1)
})
