import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { seed } from '../src/domain/index.ts'
import { assistant } from './assistant.ts'
import { qwenConfig } from './local-model.ts'
import { productionConfig, providerConfig } from './config.ts'
import { createHttpServer } from './http.ts'
import { Journal } from './store.ts'
import { notifyRest, notifyWeekly, pollTelegram } from './telegram.ts'

const simulator = process.argv.includes('--simulator')
const telegram = simulator ? null : productionConfig(process.env)
const provider = simulator ? undefined : providerConfig(process.env)
const port = Number(process.env.PORT ?? (simulator ? 4174 : 3000))
const host = simulator ? '127.0.0.1' : (process.env.HOST ?? '127.0.0.1')
const file = process.env.DATABASE_PATH ?? (simulator ? 'data/simulator.sqlite' : 'data/nextpin.sqlite')
process.umask(0o077)
if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
const db = new Journal(file, simulator ? () => seed() : undefined)
const ask = assistant(provider, db, simulator ? undefined : qwenConfig(process.env))
const app = createHttpServer(db, telegram ? { mode: 'telegram', token: telegram.token } : { mode: 'simulator' }, ask)
const controller = new AbortController()
let polling: Promise<void[]> | undefined
app.listen(port, host, () => {
  console.log(`NextPin · ${simulator ? 'Simulator' : 'Telegram'} · http://${host}:${port}`)
  if (ask.service === 'gigachat')
    console.log('GigaChat · Cloud.ru. Настройки загружены. Запросы только с согласия пользователя.')
  if (provider && process.env.QWEN_DIR)
    console.log(
      ask.qwen
        ? 'Qwen · локальный резерв готов.'
        : 'Qwen · резерв отключён. Проверьте сборку, лимит памяти и QWEN_ENABLED.',
    )
  if (telegram) {
    polling = Promise.all([
      pollTelegram(db, telegram, ask, controller.signal),
      notifyRest(db, telegram, controller.signal),
      notifyWeekly(db, telegram, controller.signal),
    ])
  }
})

function shutdown() {
  if (controller.signal.aborted) return
  controller.abort()
  app.close(async () => {
    await polling
    db.close()
  })
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
