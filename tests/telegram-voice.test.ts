import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { active } from '../src/state.ts'
import { assistant } from '../server/assistant.ts'
import { chat, type ChatReply } from '../server/chat.ts'
import { Journal } from '../server/store.ts'
import { parseUpdate, pollTelegram } from '../server/telegram.ts'
import * as speech from '../server/voice.ts'
import { decodeOgg } from '../server/voice-ogg.ts'

const from = { id: 7, is_bot: false }
const config = { token: '123:fake', url: 'https://example.invalid' }
const voice = { file_id: 'sample', duration: 4, file_size: 16, mime_type: 'audio/ogg' }
const message = { chat: { id: 7, type: 'private' }, from, voice }
const update = { update_id: 1, message }
let db: Journal
beforeEach(() => {
  db = new Journal(':memory:')
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  db.close()
})
const snapshot = () => db.read(7)
const draft = (text: string) => speech.voiceReply(db, 7, snapshot().revision, text)
const labels = (reply: ChatReply) => reply.rows?.flat().map((b) => b.text)
function click(reply: ChatReply, name: string) {
  const callback = reply.rows?.flat().find((x) => x.text === name)?.callback
  if (!callback) throw Error('Missing ' + name + ' in ' + labels(reply))
  return chat(db, 7, { callback })
}
it('принимает голос только от самого пользователя в личном чате', () => {
  expect(parseUpdate(update)).toMatchObject({ user: 7, input: { voice } })
  for (const bad of [
    { chat: { id: 7, type: 'group' } },
    { from: { ...from, id: 8 } },
    { from: { ...from, is_bot: true } },
    { voice: undefined },
    { voice: { duration: 1 } },
  ]) {
    expect(parseUpdate({ ...update, message: { ...message, ...bad } })).toBeNull()
  }
})

it('голосовая разминка создаёт редактируемый черновик с отдельной подписью усилия', () => {
  const start = snapshot()
  const reply = draft('Сгибание ног лёжа, двенадцать с половиной килограммов на десять, разминка.')
  expect(reply.text).toContain('Распознано')
  expect(reply.text).toContain('Разминка')
  expect(reply.text).toContain('12.5 кг × 10\nУсилие · Рабочий')
  const changed = click(reply, '+1')
  expect(snapshot()).toEqual(start)
  const saved = click(changed, 'Записать')
  expect(saved.text).toContain('12.5 кг × 11\nУсилие · Рабочий')
  expect(active(snapshot().diary)?.sets).toMatchObject([{ stationId: 'lying-curl', kg: 12.5, reps: 11, warmup: true }])
  expect(click(changed, 'Записать').notice).toBeTruthy()
  expect(active(snapshot().diary)?.sets).toHaveLength(1)
})
it('поддерживает точный ручной вес, защищает от дискомфорта и устаревших расшифровок', () => {
  const old = snapshot()
  const set = draft('Верхний блок 52,35 кг на восемь. Дискомфорт.')
  expect(set.text).toContain('Усилие · Дискомфорт')
  click(set, 'Записать')
  expect(active(snapshot().diary)?.sets[0]).toMatchObject({ manualWeight: true, kg: 52.35, effort: 'pain' })
  const blocked = draft('Верхний блок 40 на 10')
  expect(blocked.text).toContain('дискомфорта')
  expect(labels(blocked)).not.toContain('Записать')
  const stale = speech.voiceReply(db, 7, old.revision, 'жим от груди 50 на 10')
  expect(stale.text).toContain('изменилась')
  expect(labels(stale)).not.toContain('Записать')
})
it('не исполняет команды, не угадывает значения и не добавляет скрытые станции', () => {
  db.commit(7, {
    revision: snapshot().revision,
    operationId: 'hide',
    action: { type: 'hide', stationId: 'chest-press', hidden: true },
  })
  const start = snapshot()
  for (const phrase of [
    '/ai вопрос',
    '/start',
    '',
    'жим от груди 50 на 10',
    'верхний блок 52 на 10',
    'верхний блок 50 на 10 и 60 на 12',
    'брусья 15 на 10',
    'жим ногами',
  ]) {
    expect(labels(draft(phrase))).not.toContain('Записать')
  }
  expect(snapshot()).toEqual(start)
})

it('ограничивает размер файла и путь и не принимает повреждённый звук', async () => {
  const signal = new AbortController().signal
  const fetch = vi.fn<typeof globalThis.fetch>()
  vi.stubGlobal('fetch', fetch)
  const file_path = 'voice/file_42.oga'
  for (const path of ['https://example.org/a.ogg', '../audio.oga', 'voice/x.ogg?url=x', 'voice/../x.oga']) {
    await expect(speech.downloadVoice(config.token, { file_path: path }, signal)).rejects.toThrow()
  }
  await expect(speech.downloadVoice(config.token, { file_path, file_size: 3e6 }, signal)).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
  fetch.mockResolvedValueOnce(new Response(new Uint8Array(2097153)))
  await expect(speech.downloadVoice(config.token, { file_path }, signal)).rejects.toThrow()
  fetch.mockResolvedValueOnce(new Response('OggS'))
  const bad = await speech.downloadVoice(config.token, { file_path }, signal)
  await expect(decodeOgg(bad)).rejects.toThrow()
  expect(fetch).toHaveBeenLastCalledWith(
    'https://api.telegram.org/file/bot123:fake/' + file_path,
    expect.objectContaining({ redirect: 'error' }),
  )
})

async function poll(messages: object[], recognize: typeof speech.transcribeVoice, enabled = true) {
  const stop = new AbortController()
  const out: { text: string; reply_markup: { inline_keyboard: { text: string }[][] } }[] = []
  const getFile = vi.fn()
  const ask = vi.fn(assistant())
  const asr = vi.spyOn(speech, 'transcribeVoice').mockImplementation(recognize)
  vi.spyOn(speech, 'voiceAvailable').mockReturnValue(enabled)
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url, init) => {
      const method = String(url).split('/').at(-1)
      if (method === 'file_42.oga') return new Response('OggS')
      const payload = JSON.parse(String(init?.body))
      const result = (value: unknown) => Response.json({ ok: true, result: value })
      if (method === 'getUpdates') {
        if (!payload.offset) return result(messages)
        if (!stop.signal.aborted)
          await new Promise((resolve) => stop.signal.addEventListener('abort', resolve, { once: true }))
        return result([])
      }
      if (method === 'getFile') {
        getFile(payload.file_id)
        return result({ file_path: 'voice/file_42.oga' })
      }
      if (method === 'sendMessage') {
        out.push(payload)
        if (out.length === messages.length) stop.abort()
      }
      return result(true)
    }),
  )
  const timeout = setTimeout(() => stop.abort(), 2500)
  try {
    const service = assistant()
    await pollTelegram(db, config, Object.assign(ask, service), stop.signal)
    expect(ask).not.toHaveBeenCalled()
    expect(out).toHaveLength(messages.length)
    return { out, asr, getFile }
  } finally {
    clearTimeout(timeout)
  }
}
it('доставляет распознанный черновик кнопками, не блокируя чат и не вызывая облачного помощника', async () => {
  const messages = [
    update,
    { ...update, update_id: 2 },
    { update_id: 3, message: { chat: message.chat, from, text: '/help' } },
  ]
  const { out, getFile, asr } = await poll(messages, async () => {
    await new Promise((r) => setTimeout(r, 20))
    return 'Верхний блок 50 кг на 10'
  })
  expect(getFile).toHaveBeenCalledExactlyOnceWith('sample')
  expect(asr).toHaveBeenCalledTimes(1)
  expect(out[0].text).toContain('Уже распознаю')
  expect(out[1].text).toContain('голосом')
  expect(out[1].text).toContain('Сделал восемь, почти до отказа')
  expect(out[2].text).toContain('50 кг × 10')
  expect(out[2].reply_markup.inline_keyboard.flat().some((b) => b.text === 'Записать')).toBe(true)
  expect(active(snapshot().diary)).toBeUndefined()
})
it('возвращает голосовую команду по последнему подходу для подтверждения прямо в Telegram', async () => {
  click(draft('Верхний блок 50 на 10'), 'Записать')
  const before = snapshot()
  const { out } = await poll([update], async () => 'Добавь пять килограмм')
  expect(out[0].text).toContain('Тяга верхнего блока')
  expect(out[0].text).toContain('55 кг × 10')
  expect(out[0].reply_markup.inline_keyboard.flat().some((b) => b.text === 'Записать')).toBe(true)
  expect(snapshot()).toEqual(before)
})
it('на старте подсказывает голосовой ввод только при установленной модели', async () => {
  const start = [{ update_id: 1, message: { chat: message.chat, from, text: '/start' } }]
  const { out } = await poll(start, async () => '')
  expect(out[0].text).toContain('Можно голосом до 30 секунд')
  expect(out[0].text).toContain('Верхний блок пятьдесят на десять')
})
it('отклоняет неподходящие файлы до скачивания', async () => {
  const messages = [{ duration: 31 }, { file_size: 3e6 }, { mime_type: 'audio/mp3' }].map((extra, i) => ({
    update_id: i + 1,
    message: { ...message, voice: { ...voice, ...extra } },
  }))
  const { out, asr, getFile } = await poll(messages, async () => '')
  expect(out[0].text).toContain('30 секунд')
  expect(out[1].text).toContain('2 МБ')
  expect(out[2].text).toContain('Ogg Opus')
  expect(getFile).not.toHaveBeenCalled()
  expect(asr).not.toHaveBeenCalled()
})
it('в выключенном режиме не загружает файл', async () => {
  const { out, getFile } = await poll([update], async () => '', false)
  expect(out[0].text).toContain('недоступен')
  expect(getFile).not.toHaveBeenCalled()
})
it('при ошибке распознавания возвращает кнопки без технических деталей', async () => {
  const { out } = await poll([update], async () => {
    throw new Error('secret')
  })
  expect(out[0].text).toContain('Не удалось распознать')
  expect(out[0].text).not.toContain('secret')
  expect(out[0].reply_markup.inline_keyboard[0][0].text).toContain('упражнение')
})
