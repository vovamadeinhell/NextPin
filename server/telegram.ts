import { setTimeout as delay } from 'node:timers/promises'
import { weeklyReport } from '../src/domain/coach.ts'
import { muscleNames } from '../src/domain/catalog.ts'
import { z } from 'zod'
import { AssistantError, type Assistant } from './assistant.ts'
import { chat, chatSchema, type ChatInput, type ChatReply } from './chat.ts'
import type { Journal } from './store.ts'
import { currentModel, withModel, ModelBusy } from './local-model.ts'
import {
  downloadVoice,
  transcribeVoice,
  voiceAvailable,
  voiceFallback,
  voiceHint,
  resolveVoice,
  voiceSchema,
  type Voice,
} from './voice.ts'

export type Telegram = { token: string; url: string }
const positiveId = z.number().int().positive()
const sender = z.object({ id: positiveId, is_bot: z.literal(false) })
const privateChat = z.object({ id: positiveId, type: z.literal('private') })
const updateSchema = z.object({
  update_id: z.number().int(),
  message: z
    .object({ chat: privateChat, from: sender, text: z.string().optional(), voice: voiceSchema.optional() })
    .optional(),
  callback_query: z
    .object({
      id: z.string(),
      data: z.string(),
      from: sender,
      message: z.object({ chat: privateChat, message_id: positiveId.optional() }),
    })
    .optional(),
})

export function parseUpdate(raw: unknown) {
  const parsed = updateSchema.safeParse(raw)
  if (!parsed.success) return null
  const { message, callback_query: callback } = parsed.data
  if (callback && callback.from.id === callback.message.chat.id) {
    return {
      user: callback.from.id,
      input: { callback: callback.data },
      callbackId: callback.id,
      messageId: callback.message.message_id,
    }
  }
  if (message && message.from.id === message.chat.id) {
    if (message.voice) return { user: message.from.id, input: { voice: message.voice } }
    if (message.text !== undefined) return { user: message.from.id, input: { text: message.text.trim() } }
  }
  return null
}

async function replyTo(db: Journal, user: number, input: ChatInput, ask: Assistant): Promise<ChatReply> {
  if ('text' in input && /^\/ai(?:\s|$)/.test(input.text)) {
    if (ask.service === 'off') return { text: 'Ассистент пока не подключён.' }
    const text = input.text.slice(3).trim()
    if (!text || text.length > 1500) return { text: 'После /ai добавьте вопрос или заметку до 1500 символов.' }
    try {
      const { diary } = db.read(user)
      const result = await ask(user, diary, text)
      const dates = diary.sessions
        .filter((s) => result.sourceSessionIds.includes(s.id))
        .map((s) => new Date(s.startedAt).toLocaleDateString('ru-RU', { timeZone: 'UTC' }))
      const source =
        result.provider === 'qwen'
          ? 'Qwen'
          : result.provider === 'nextpin'
            ? 'NextPin'
            : ask.service === 'gigachat'
              ? 'GigaChat'
              : 'ИИ-ассистент'
      return { text: result.answer + '\n\nОтвет от ' + source + ' · Тренировки · ' + dates.join(', ') }
    } catch (error) {
      if (error instanceof AssistantError) return { text: error.message }
      throw error
    }
  }
  const checked = chatSchema.safeParse(input)
  if (!checked.success) return { text: 'Нажми /start, чтобы выбрать упражнение и записать подход кнопками.' }
  const reply = chat(db, user, checked.data)
  if ('text' in input && /^\/(start|help)\b/.test(input.text) && voiceAvailable()) {
    reply.text +=
      '\n\nМожно голосом до 30 секунд. Скажи «Верхний блок пятьдесят на десять». После записи можно сказать «Ещё один такой же». Распознаю на сервере бота и покажу подход для проверки.'
    if (input.text.startsWith('/help'))
      reply.text +=
        '\n\nОдна команда в голосовом. За основу возьму последний сохранённый подход этой тренировки.\n• «Добавь пять килограммов» или «Убавь два с половиной килограмма»\n• «Сделал восемь, почти до отказа»\n• «Последний подход был на десять, исправь»\n• «Следующее упражнение»\n• «Поставь отдых на две минуты» во время отдыха\nИзменения сохраняются только после нажатия кнопки.'
  }
  if (ask.service !== 'off' && 'text' in input && input.text === '/status') {
    const model = db.read(user).diary.aiModel ?? 'auto'
    const primary = ask.service === 'gigachat' ? 'GigaChat' : 'облачный ассистент'
    const remaining = ask.quota(user)
    reply.text += '\n\nАнализ дневника · '
    if (model === 'qwen') {
      reply.text += ask.qwen ? 'Только Qwen, без обращения в облако.' : 'Только Qwen. Сейчас недоступна.'
    } else if (model === 'gigachat' || !ask.qwen) {
      reply.text += 'Только ' + primary + '.'
    } else {
      reply.text +=
        remaining === 0
          ? 'Авто. Лимит исчерпан, на вопросы /ai ответит Qwen на сервере бота.'
          : 'Авто. Сначала ' + primary + ', при сбое или исчерпании лимита — Qwen.'
    }
    if (remaining !== undefined)
      reply.text +=
        '\n' + primary + ' · осталось запросов в NextPin на сегодня — ' + remaining + '. Обновление в 03:00 мск.'
  }
  if (ask.service !== 'off' && 'text' in input && /^\/help\b/.test(input.text)) {
    reply.text +=
      '\n\nВ итогах занятия есть кнопка «Разобрать тренировку». Для вопросов по дневнику разреши анализ в NextPin. На такие вопросы отвечу по записям без расхода лимита:\n/ai Сколько подходов в последней тренировке?\n/ai Какой вес и повторы последнего подхода жима ногами?'
    if (ask.qwen)
      reply.text +=
        '\nВыбери модель в NextPin → Настройки → Анализ дневника. Попробуй «/ai Как изменились повторы в тяге верхнего блока?»'
  }
  return reply
}

const cannotEdit = Symbol('cannotEdit')

function telegramApi(config: Telegram, signal: AbortSignal) {
  return async function api(method: string, payload: object) {
    const response = await fetch(`https://api.telegram.org/bot${config.token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(method === 'getUpdates' ? 40_000 : 10_000)]),
      body: JSON.stringify(payload),
      redirect: 'error',
    })
    if (method === 'editMessageText' && response.status === 400) {
      const { description } = await response.json()
      if (/message (?:is )?not modified/i.test(description)) return
      if (/message to edit not found|message (?:can't|cannot) be edited|message_id_invalid/i.test(description))
        return cannotEdit
    }
    if (!response.ok) throw new Error('Telegram API ' + response.status)
    return z.object({ ok: z.literal(true), result: z.unknown() }).parse(await response.json()).result
  }
}

export async function notifyWeekly(db: Journal, config: Telegram, signal: AbortSignal) {
  const api = telegramApi(config, signal)
  while (!signal.aborted) {
    try {
      for (const { user, at } of db.takeWeekly()) {
        if (signal.aborted) return
        if (!positiveId.safeParse(user).success) continue
        const diary = db.weeklyDiary(user)
        if (!diary?.weeklyReport) continue
        const { current, most, least, summary } = weeklyReport(diary, at)
        const text = [
          'Неделя в NextPin',
          'Тренировок · ' + current.sessions + '   Подходов · ' + current.sets,
          'Тоннаж · ' + current.tonnage.toLocaleString('ru-RU') + ' кг',
          summary,
          most.length ? 'Больше нагрузки · ' + most.map((m) => muscleNames[m]).join(', ') : '',
          least.length ? 'Меньше нагрузки · ' + least.map((m) => muscleNames[m]).join(', ') : '',
          'Управление отчётами — в настройках NextPin.',
        ]
          .filter(Boolean)
          .join('\n')
        await api('sendMessage', { chat_id: user, text }).catch(() => {
          if (!signal.aborted) console.warn('Не удалось доставить отчёт за неделю.')
        })
      }
    } catch {
      if (!signal.aborted) console.warn('Не удалось проверить очередь отчётов.')
    }
    await delay(60000, undefined, { signal }).catch(() => undefined)
  }
}
export async function notifyRest(db: Journal, config: Telegram, signal: AbortSignal) {
  const api = telegramApi(config, signal)
  while (!signal.aborted) {
    try {
      const due = db.takeRestNotifications()
      await Promise.all(
        due.map(async (user) => {
          if (signal.aborted || !positiveId.safeParse(user).success) return
          try {
            await api('sendMessage', { chat_id: user, text: 'Отдых завершён' })
          } catch {
            // An uncertain send may already have reached Telegram. Never repeat a rest alert.
            if (!signal.aborted) console.warn('Не удалось отправить уведомление об отдыхе в Telegram.')
          }
        }),
      )
    } catch {
      if (!signal.aborted) console.warn('Не удалось проверить очередь уведомлений об отдыхе.')
    }
    await delay(1000, undefined, { signal }).catch(() => undefined)
  }
}

export async function pollTelegram(db: Journal, config: Telegram, ask: Assistant, signal: AbortSignal) {
  const api = telegramApi(config, signal)
  let offset = 0
  let retry = 1000
  const web_app = { url: config.url }
  function payloadFor(user: number, reply: ChatReply) {
    const buttons = reply.rows ?? reply.buttons?.map((b) => [b]) ?? []
    const rows = buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.callback })))
    const showApp = reply.showApp ?? !reply.rows
    return {
      chat_id: user,
      text: reply.text,
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: showApp ? [...rows, [{ text: 'Открыть NextPin', web_app }]] : rows },
    }
  }
  // One bounded worker for the whole container, independent of polling and rest alerts.
  let processing: Promise<void> | undefined
  async function answerVoice(user: number, voice: Voice) {
    let reply: ChatReply
    try {
      const { revision } = db.read(user)
      const text = await withModel('voice', async () => {
        const file = await api('getFile', { file_id: voice.file_id })
        const bytes = await downloadVoice(config.token, file, signal)
        return transcribeVoice(bytes, signal)
      })
      if (signal.aborted) return
      reply = await resolveVoice(db, user, revision, text, ask.localModel)
    } catch (error) {
      if (signal.aborted) return
      reply = voiceFallback(
        error instanceof ModelBusy
          ? 'Сейчас разбираю тренировку. Повтори голосовое через несколько секунд.'
          : 'Не удалось распознать голосовое. Повтори короткой фразой или запиши подход кнопками.',
      )
    }
    if (!signal.aborted) await api('sendMessage', payloadFor(user, reply))
  }
  // Do not hold up chat buttons or other users while a model is generating.
  // Limit each chat to one pending question, and stop delivery on shutdown.
  const pending = new Set<number>()
  async function answerQuestion(user: number, input: ChatInput) {
    pending.add(user)
    try {
      const { revision } = db.read(user)
      const reply = await replyTo(db, user, input, ask)
      if (signal.aborted) return
      const text = db.unchanged(user, revision)
        ? reply.text
        : 'Дневник изменился, пока готовился ответ. Проверь актуальные данные в NextPin.'
      await api('sendMessage', { chat_id: user, text, link_preview_options: { is_disabled: true } })
    } catch {
      if (!signal.aborted) console.warn('Не удалось отправить ответ ассистента Telegram.')
    } finally {
      pending.delete(user)
    }
  }
  let menuSet = false
  while (!signal.aborted) {
    try {
      if (!menuSet) {
        await api('setChatMenuButton', { menu_button: { type: 'web_app', text: 'NextPin', web_app } })
        const commands = [
          { command: 'start', description: 'Записать подход в чате' },
          { command: 'status', description: 'Показать текущую тренировку' },
          { command: 'help', description: 'Как записать подход' },
        ]
        if (ask.service !== 'off') commands.push({ command: 'ai', description: 'Задать вопрос по дневнику' })
        await api('setMyCommands', { scope: { type: 'all_private_chats' }, commands }).catch(() => {
          if (!signal.aborted) console.warn('Не удалось обновить список команд Telegram.')
        })
        menuSet = true
      }
      const updates = await api('getUpdates', {
        offset,
        timeout: 25,
        allowed_updates: ['message', 'callback_query'],
      })
      retry = 1000
      for (const raw of z.array(z.object({ update_id: z.number().int() }).passthrough()).parse(updates)) {
        if (signal.aborted) return
        offset = raw.update_id + 1
        const incoming = parseUpdate(raw)
        if (!incoming) continue
        const { user, input, callbackId, messageId } = incoming
        if (input.voice) {
          const hint =
            voiceHint(input.voice) ??
            (!voiceAvailable()
              ? 'Голосовой ввод сейчас недоступен. Запиши подход кнопками.'
              : currentModel() === 'qwen'
                ? 'Сейчас разбираю тренировку. Повтори голосовое через несколько секунд.'
                : processing
                  ? 'Уже распознаю голосовое. Повтори через несколько секунд.'
                  : undefined)
          if (hint) await api('sendMessage', payloadFor(user, voiceFallback(hint))).catch(() => undefined)
          else
            processing = answerVoice(user, input.voice)
              .catch(() => {
                if (!signal.aborted) console.warn('Не удалось доставить ответ на голосовое.')
              })
              .finally(() => {
                processing = undefined
              })
          continue
        }
        const inline = input.callback?.startsWith('np:')
        const acknowledge = (text?: string) =>
          api('answerCallbackQuery', { callback_query_id: callbackId, text }).catch(() => undefined)
        let acknowledgement = callbackId && !inline ? acknowledge() : undefined
        try {
          if (input.text && /^\/ai(?:\s|$)/.test(input.text)) {
            if (pending.has(user))
              await api('sendMessage', { chat_id: user, text: 'Ответ уже готовится. Ещё один запрос не отправлен.' })
            else void answerQuestion(user, input)
            continue
          }
          const reply = await replyTo(db, user, input, ask)
          // Inline actions only read local state. Send their acknowledgement
          // alongside the edit, or just a toast for an outdated tap.
          if (inline && callbackId) {
            acknowledgement = acknowledge(reply.notice)
            if (reply.notice) continue
          }
          const payload = payloadFor(user, reply)
          // One live card for the button flow. Only resend when Telegram confirms
          // the old message is unavailable, never after an uncertain network error.
          if (messageId && inline) {
            const result = await api('editMessageText', { ...payload, message_id: messageId })
            if (result !== cannotEdit) continue
          }
          await api('sendMessage', payload)
        } catch {
          if (!signal.aborted) console.warn('Не удалось обработать сообщение Telegram.')
        } finally {
          if (callbackId) await (acknowledgement ?? acknowledge())
        }
      }
    } catch {
      if (signal.aborted) return
      console.warn('Нет ответа Bot API. Проверьте сеть, токен и отсутствие webhook.')
      await delay(retry, undefined, { signal }).catch(() => undefined)
      retry = Math.min(retry * 2, 30_000)
    }
  }
  await processing
}
