import type { Provider } from './assistant.ts'
import type { Telegram } from './telegram.ts'

function httpsUrl(raw?: string) {
  if (!raw || !URL.canParse(raw)) return null
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null
  return url
}
function dailyLimit(raw: string | undefined, fallback: number) {
  const limit = Number(raw ?? fallback)
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new Error('Суточные лимиты GigaChat должны быть положительными целыми числами.')
  return limit
}

export function productionConfig(env: NodeJS.ProcessEnv): Telegram {
  const token = env.BOT_TOKEN?.trim() || env.TELEGRAM_BOT_TOKEN?.trim()
  const domain = env.DOMAIN?.trim()
  const fromHost = domain && !domain.includes('://') ? 'https://' + domain : domain
  const url = httpsUrl(env.MINI_APP_URL?.trim() || fromHost)
  if (!token || !/^\d+:[\w-]+$/.test(token) || url?.pathname !== '/') {
    throw new Error('Укажите BOT_TOKEN и HTTPS-адрес MINI_APP_URL или включите домен на BotHost.')
  }
  return { token, url: url.href }
}

export function providerConfig(env: NodeJS.ProcessEnv): Provider | undefined {
  const { AI_BASE_URL, AI_API_KEY: key, AI_MODEL: model } = env
  const cloudKey = env.CLOUDRU_API_KEY?.trim()
  if (cloudKey || env.CLOUDRU_MODEL) {
    if (key || model || AI_BASE_URL) throw new Error('Настройте только один сервис ИИ.')
    if (!cloudKey || /\s/.test(cloudKey)) throw new Error('Укажите секрет CLOUDRU_API_KEY без префикса Bearer.')
    if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('Для Cloud.ru нужна проверка сертификатов TLS.')
    if (/^[0-9a-f-]{36}:/i.test(Buffer.from(cloudKey, 'base64').toString('utf8'))) {
      throw new Error('Укажите Key Secret из Cloud.ru для CLOUDRU_API_KEY.')
    }
    const name = env.CLOUDRU_MODEL?.trim() || 'GigaChat/GigaChat-4-708B-A41'
    if (!/^(?:GigaChat|ai-sage)\/GigaChat[\w.-]+$/.test(name)) throw new Error('Проверьте идентификатор CLOUDRU_MODEL.')
    return {
      baseUrl: 'https://foundation-models.api.cloud.ru/v1',
      key: cloudKey,
      model: name,
      limits: {
        personal: dailyLimit(env.GIGACHAT_DAILY_LIMIT, 10),
        total: dailyLimit(env.GIGACHAT_GLOBAL_DAILY_LIMIT, 100),
      },
    }
  }
  if (!key && !model && !AI_BASE_URL) return
  const baseUrl = httpsUrl(AI_BASE_URL ?? 'https://api.openai.com/v1')
  if (!baseUrl || !key || !model) throw new Error('Проверьте AI_BASE_URL, AI_API_KEY и AI_MODEL.')
  return { baseUrl: baseUrl.href, key, model }
}
