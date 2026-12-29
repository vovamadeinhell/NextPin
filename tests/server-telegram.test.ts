import { expect, it, vi } from 'vitest'
import { chat } from '../server/chat.ts'
import { pollTelegram } from '../server/telegram.ts'
import { Journal } from '../server/store.ts'
import { assistant } from '../server/assistant.ts'
import { active } from '../src/state.ts'

it('склоняет количество подходов в /status после сохранения через бота', () => {
  const db = new Journal(':memory:')
  try {
    const forms: Record<number, string> = {
      1: 'подход',
      2: 'подхода',
      4: 'подхода',
      5: 'подходов',
      11: 'подходов',
      12: 'подходов',
      14: 'подходов',
      21: 'подход',
      22: 'подхода',
    }
    for (let n = 1; n <= 22; n++) {
      const draft = chat(db, 1, { text: 'жим ногами 95×10' })
      const saved = chat(db, 1, { callback: draft.buttons![0].callback })
      expect(saved.text).toContain('Записано')
      if (forms[n]) {
        expect(chat(db, 1, { text: '/status' }).text).toContain(`Свободная тренировка · ${n} ${forms[n]}.`)
      }
    }
  } finally {
    db.close()
  }
})

it('объясняет неполный ввод, ошибки веса и повторов без создания подхода', () => {
  const db = new Journal(':memory:')
  try {
    const initial = db.read(1)
    for (const [text, hint] of [
      ['жим ногами', 'Укажите вес и повторы. Например, «жим ногами 95×10»'],
      ['жим ногами 0x10', 'Минимальный вес для этого упражнения — 35 кг'],
      ['жим ногами -5х10', 'Вес -5 кг недоступен'],
      ['жим ногами 560×10', 'Максимальный вес для этого упражнения — 550 кг'],
      ['верхний блок 52,3х10', '50 и 52.5 кг'],
      ['жим ногами 95х0', 'число повторов от 1 до 100'],
      ['жим ногами 95х101', 'число повторов от 1 до 100'],
      ['жим ногами 95х10 спинка 21', 'Проверьте усилие и настройки'],
      ['несуществующий станок 50x10', 'Проверьте название'],
    ]) {
      const reply = chat(db, 1, { text })
      expect(reply.text).toContain(hint)
      expect(reply.buttons).toBeUndefined()
    }
    expect(db.read(1)).toEqual(initial)
  } finally {
    db.close()
  }
})

it('разрешает нулевое отягощение со своим весом и ограничивает противовес по замерам', () => {
  const db = new Journal(':memory:')
  try {
    const text = 'гипер 0×10'
    expect(chat(db, 1, { text }).text).toContain('укажите вес тела')
    db.commit(1, {
      revision: db.read(1).revision,
      operationId: 'measurement',
      action: { type: 'measure', value: { at: Date.now(), bodyKg: 80 } },
    })
    const draft = chat(db, 1, { text })
    expect(draft.text).toContain('+0 кг × 10')
    expect(chat(db, 1, { callback: draft.buttons![0].callback }).text).toContain('Записано')
    expect(chat(db, 1, { text: 'гравитрон 80×10' }).text).toContain('Максимальный вес для этого упражнения — 75 кг')
  } finally {
    db.close()
  }
})

it('registers the menu, receives a private message, acknowledges an inline callback and stores its set', async () => {
  const db = new Journal(':memory:')
  const stop = new AbortController()
  const config = { url: 'https://example.invalid/', token: '123:test' }
  const from = { id: 77, is_bot: false }
  const chat = { type: 'private', id: 77 }
  let callback = ''
  let message = ''
  const methods: string[] = []
  const offsets: number[] = []
  const requests = vi.fn<typeof fetch>(async (url, init) => {
    const method = String(url).split('/').at(-1)!
    methods.push(method)
    const params: unknown = JSON.parse(String(init?.body))
    if (methods.length > 7) {
      stop.abort()
      throw new Error('Unexpected retry')
    }
    if (method === 'getUpdates') {
      offsets.push((params as { offset: number }).offset)
      const update = !callback
        ? { update_id: 100, message: { chat, from, text: 'верхний блок 57.5х10 рабочий сиденье 4' } }
        : { update_id: 101, callback_query: { id: 'query', data: callback, from, message: { chat } } }
      return Response.json({ ok: true, result: [update] })
    }
    if (method === 'sendMessage') {
      const payload = params as {
        text: string
        reply_markup: { inline_keyboard: { callback_data: string }[][] }
      }
      if (!callback) callback = payload.reply_markup.inline_keyboard[0][0].callback_data
      else {
        message = payload.text
        stop.abort()
      }
    }
    return Response.json({ ok: true, result: true })
  })
  vi.stubGlobal('fetch', requests)
  try {
    await pollTelegram(db, config, assistant(), stop.signal)
    expect(methods).toEqual([
      'setChatMenuButton',
      'setMyCommands',
      'getUpdates',
      'sendMessage',
      'getUpdates',
      'answerCallbackQuery',
      'sendMessage',
    ])
    expect(JSON.parse(String(requests.mock.calls[1][1]?.body))).toMatchObject({
      scope: { type: 'all_private_chats' },
      commands: [{ command: 'start' }, { command: 'status' }, { command: 'help' }],
    })
    expect(offsets).toEqual([0, 101])
    expect(callback).toMatch(/^save:/)
    expect(message).toContain('Записано')
    const { diary } = db.read(77)
    expect(diary.setups.pulldown.seat).toBe(4)
    expect(active(diary)?.sets).toMatchObject([{ stationId: 'pulldown', kg: 57.5, reps: 10, effort: 'work' }])
  } finally {
    vi.unstubAllGlobals()
    db.close()
  }
})
