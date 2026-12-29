import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { expect, test, type APIResponse } from '@playwright/test'
import { z } from 'zod'
import { assistant } from '../server/assistant.ts'
import { createHttpServer } from '../server/http.ts'
import { Journal } from '../server/store.ts'
import { seed } from '../src/domain/index.ts'
import { diarySchema } from '../src/model.ts'

const token = '123:local-test'
const snapshot = z.object({ revision: z.number().int(), diary: diarySchema })

async function withServer(mode: 'telegram' | 'simulator', run: (url: string) => Promise<void>) {
  const journal = new Journal(':memory:', mode === 'simulator' ? seed : undefined)
  const server = createHttpServer(journal, mode === 'telegram' ? { mode, token } : { mode }, assistant())
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected a local TCP port')
    await run('http://127.0.0.1:' + address.port)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    journal.close()
  }
}

function auth(id: number) {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id, first_name: 'Имя пользователя' }),
  })
  const secret = createHmac('sha256', 'WebAppData').update(token).digest()
  const data = Array.from(params, ([k, v]) => k + '=' + v).join('\n')
  params.set('hash', createHmac('sha256', secret).update(data).digest('hex'))
  return { Authorization: 'tma ' + params.toString() }
}

async function readState(response: APIResponse, status = 200) {
  expect(response.status()).toBe(status)
  expect(response.headers()['cache-control']).toBe('no-store')
  return snapshot.parse(await response.json())
}

test('HTML подключает SDK только в Telegram, оба сервера отвечают на /health', async ({ request }) => {
  const demo = await request.get('/')
  await expect(demo).toBeOK()
  expect(await demo.text()).not.toMatch(/telegram-web-app\.js|<meta name="mode"/)
  for (const mode of ['telegram', 'simulator'] as const) {
    await withServer(mode, async (url) => {
      const health = await request.get(url + '/health')
      await expect(health).toBeOK()
      expect(await health.json()).toEqual({ ok: true })
      const response = await request.get(url + '/')
      await expect(response).toBeOK()
      const html = await response.text()
      expect(html).toContain('<meta name="mode" content="' + mode + '">')
      if (mode === 'telegram') {
        expect(html).toContain('https://telegram.org/js/telegram-web-app.js')
        expect(html.indexOf('telegram-web-app.js')).toBeLessThan(html.indexOf('<script type="module"'))
      } else {
        expect(html).not.toContain('telegram-web-app.js')
      }
    })
  }
})

test('Telegram проверяет подпись, разделяет пользователей и принимает повтор офлайн-операции один раз', async ({
  request,
}) => {
  await withServer('telegram', async (url) => {
    const headers = auth(71)
    const state = url + '/api/state'
    const operation = url + '/api/operation'
    const unauthorized = await request.get(state)
    const forged = await request.get(state, { headers: { Authorization: headers.Authorization + '&extra=1' } })
    expect(unauthorized.status()).toBe(401)
    expect(forged.status()).toBe(401)
    expect(await forged.json()).toEqual(await unauthorized.json())

    const base = await readState(await request.get(state, { headers }))
    expect(base.diary.sessions).toHaveLength(0)
    const set = {
      id: 'set-1',
      stationId: 'pulldown',
      kg: 57.5,
      reps: 10,
      effort: 'work',
      bodyKg: 0,
      at: Date.now(),
    }
    const data = {
      operationId: 'local-1',
      revision: base.revision,
      action: { type: 'log', sessionId: 'session-1', set },
    }
    const saved = await readState(await request.post(operation, { headers, data }))
    expect(saved.revision).toBe(base.revision + 1)
    expect(saved.diary.sessions[0].sets).toEqual([set])
    const retry = await readState(await request.post(operation, { headers, data }))
    expect(retry).toEqual(saved)
    const stale = await request.post(operation, { headers, data: { ...data, operationId: 'local-2' } })
    expect(await readState(stale, 409)).toEqual(saved)
    const unchanged = await request.get(state + '?revision=' + saved.revision, { headers })
    expect(unchanged.status()).toBe(204)

    const other = await readState(await request.get(state, { headers: auth(72) }))
    expect(other.diary.sessions).toHaveLength(0)
    const profile = url + '/api/profile'
    const conflict = await request.delete(profile, { headers, data: { revision: base.revision } })
    expect(await readState(conflict, 409)).toEqual(saved)
    const deleted = await request.delete(profile, { headers, data: { revision: saved.revision } })
    expect(deleted.status()).toBe(204)
    expect((await readState(await request.get(state, { headers }))).diary.sessions).toHaveLength(0)
    expect(await readState(await request.get(state, { headers: auth(72) }))).toEqual(other)
  })
})

test('Сервер отклоняет повторный подход после дискомфорта даже от старой версии Mini App', async ({ request }) => {
  await withServer('telegram', async (url) => {
    const headers = auth(72)
    const state = () => request.get(url + '/api/state', { headers }).then((r) => readState(r))
    const log = (revision: number, id: string, effort: string, kg: number, reps: number) =>
      request.post(url + '/api/operation', {
        headers,
        data: {
          revision,
          operationId: 'op-' + id,
          action: {
            type: 'log',
            sessionId: 'workout',
            set: { id, stationId: 'pulldown', kg, reps, effort, bodyKg: 0, at: Date.now() },
          },
        },
      })
    const saved = await readState(await log((await state()).revision, 'first', 'pain', 50, 10))
    expect((await log(saved.revision, 'second', 'work', 45, 8)).status()).toBe(422)
    expect(await state()).toEqual(saved)
  })
})

test('Синхронизация с чатом останавливает открытую форму и таймер Mini App', async ({ page }) => {
  await withServer('simulator', async (url) => {
    await page.goto(url)
    const app = page.locator('#mini-app')
    const record = app.getByRole('button', { name: 'Записать подход' })
    const timer = page.getByRole('button', { name: 'Таймер отдыха' })
    await record.click()
    await expect(timer).toBeVisible()
    await expect(app.locator('.sync-pending')).toHaveCount(0)
    await page.getByRole('textbox', { name: 'Сообщение' }).fill('жим от груди 50х10 дискомфорт')
    await page.getByRole('button', { name: 'Отправить' }).click()
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(app.locator('.exercise-stop')).toContainText('50 кг × 10')
    await expect(timer).toHaveCount(0)
    await expect(record).toHaveCount(0)
    await app.getByRole('button', { name: /Тяга верхнего блока/ }).click()
    await expect(record).toBeEnabled()
    await app.getByRole('button', { name: /Жим от груди сидя/ }).click()
    await expect(record).toHaveCount(0)
    await expect(app.getByText('Отмечен дискомфорт. Смените упражнение.')).toBeVisible()
  })
})

for (const conflict of [false, true]) {
  test(`Автокопия · ${conflict ? 'конфликт 409 без ложного успеха' : 'успех только после подтверждения повтора'}`, async ({
    page,
    request,
  }) => {
    await withServer('simulator', async (url) => {
      const state = () => request.get(url + '/api/state').then((r) => readState(r))
      const operation = url + '/api/operation'
      const update = async (revision: number, type: 'restNotifications' | 'weeklyReport') =>
        readState(
          await request.post(operation, {
            headers: { 'X-NextPin': '1' },
            data: { operationId: type, revision, action: { type, value: true } },
          }),
        )
      const initial = await update((await state()).revision, 'restNotifications')
      await page.goto(url)
      await page.getByRole('button', { name: 'Настройки', exact: true }).click()
      await page.getByRole('button', { name: 'Открыть автокопии' }).click()
      await page.getByRole('button', { name: /^За день/ }).click()
      await page.getByRole('button', { name: 'Импортировать копию' }).click()

      // Keep the operation in flight while another client changes the diary,
      // or drop the first response after the server has applied the import.
      let resume!: () => void
      const hold = new Promise<void>((resolve) => {
        resume = resolve
      })
      const sent = page.waitForRequest(operation)
      await page.route(operation, async (route) => {
        await hold
        if (conflict) return route.continue()
        await route.fetch()
        await route.fulfill({ status: 204 })
      })
      const success = page.getByText('Копия импортирована', { exact: true })
      let changed
      try {
        await page.getByRole('button', { name: 'Импортировать', exact: true }).click()
        expect((await sent).postDataJSON().action.type).toBe('import')
        await expect(page.locator('.sync-pending')).toBeVisible()
        await expect(success).toHaveCount(0)
        if (conflict) changed = await update(initial.revision, 'weeklyReport')
      } finally {
        resume()
      }
      if (conflict) {
        await expect(page.locator('.conflict')).toBeVisible()
        await expect(success).toHaveCount(0)
        await page.getByRole('button', { name: 'Принять версию сервера' }).click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Загрузить', exact: true }).click()
        await expect(page.locator('.conflict')).toHaveCount(0)
        await expect(success).toHaveCount(0)
        expect(await state()).toEqual(changed)
      } else {
        await expect(page.locator('.sync')).toContainText('Нет связи')
        await expect(success).toHaveCount(0)
        await page.unroute(operation)
        await page.evaluate(() => window.dispatchEvent(new Event('online')))
        await expect(success).toBeVisible()
        expect((await state()).diary.restNotifications).toBeUndefined()
      }
    })
  })
}

test('Старая офлайн-очередь после дискомфорта доступна для экспорта без отправки на сервер', async ({
  page,
  request,
}) => {
  await withServer('simulator', async (url) => {
    const base = await readState(await request.get(url + '/api/state'))
    const session = base.diary.sessions.at(-1)!
    const pending = ['pain', 'work'].map((effort, index) => ({
      operationId: 'old-' + index,
      action: {
        type: 'log',
        sessionId: session.id,
        set: { ...session.sets[0], id: 'old-set-' + index, at: Date.now() + index, effort },
      },
    }))
    await page.addInitScript(
      (ledger) => {
        localStorage.setItem('nextpin.v1.simulator', JSON.stringify(ledger))
      },
      { base, pending },
    )
    const posts: string[] = []
    page.on('request', (req) => {
      if (req.url().endsWith('/api/operation')) posts.push(req.url())
    })
    await page.goto(url)
    const conflict = page.locator('.conflict')
    await expect(conflict).toBeVisible()
    await expect(page.locator('.exercise-stop')).toBeVisible()
    const download = page.waitForEvent('download')
    await conflict.getByRole('button', { name: 'Скачать копию' }).click()
    const copy = diarySchema.parse(JSON.parse(await readFile(await (await download).path(), 'utf8')))
    expect(copy.sessions.at(-1)?.sets.slice(-2)).toEqual(pending.map((p) => p.action.set))
    await conflict.getByRole('button', { name: 'Принять версию сервера' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Загрузить', exact: true }).click()
    await expect(conflict).toHaveCount(0)
    await expect(page.locator('.history-line')).toHaveCount(session.sets.length)
    expect(posts).toEqual([])
  })
})

test('Разбор тренировки требует входа и согласия, принимает только ссылку на запись из дневника', async ({
  request,
}) => {
  const data = { sessionId: 'session-1', focus: 'summary' }
  await withServer('telegram', async (url) => {
    const endpoint = url + '/api/ai'
    const headers = auth(71)
    expect((await request.post(endpoint, { data })).status()).toBe(401)
    const forged = await request.post(endpoint, { headers, data: { ...data, aiConsent: true, sessions: [] } })
    expect(forged.status()).toBe(422)
    for (const query of [
      data,
      { ...data, focus: 'next', text: 'На что обратить внимание?' },
      { text: 'Как идёт тренировка?' },
    ]) {
      const denied = await request.post(endpoint, { headers, data: query })
      expect(denied.status()).toBe(403)
      expect(denied.headers()['cache-control']).toBe('no-store')
    }
  })
  await withServer('simulator', async (url) => {
    expect((await request.post(url + '/api/ai', { headers: { 'X-NextPin': '1' }, data })).status()).toBe(503)
  })
})

test('Симулятор отклоняет чужой Origin и синхронизирует подтверждённый черновик с Mini App', async ({ request }) => {
  await withServer('simulator', async (url) => {
    const state = url + '/api/state'
    const chat = url + '/api/chat'
    const data = { text: 'верхний блок 57.5х10 рабочий сиденье 4' }
    const before = await readState(await request.get(state))
    expect(before.diary.sessions).toHaveLength(29)
    const foreign = await request.post(chat, {
      headers: { Origin: 'https://example.invalid', 'X-NextPin': '1' },
      data,
    })
    expect(foreign.status()).toBe(403)
    expect((await request.post(chat, { data })).status()).toBe(403)
    const draft = await request.post(chat, { headers: { Origin: url }, data })
    await expect(draft).toBeOK()
    const { buttons } = z
      .object({ buttons: z.array(z.object({ callback: z.string() })).min(1) })
      .parse(await draft.json())
    expect((await readState(await request.get(state))).revision).toBe(before.revision)
    const save = { headers: { 'X-NextPin': '1' }, data: { callback: buttons[0].callback } }
    await expect(await request.post(chat, save)).toBeOK()
    await expect(await request.post(chat, save)).toBeOK()
    const after = await readState(await request.get(state))
    expect(after.revision).toBe(before.revision + 1)
    expect(after.diary.sessions.at(-1)?.sets.at(-1)).toMatchObject({ stationId: 'pulldown', kg: 57.5, reps: 10 })
    expect(after.diary.setups.pulldown.seat).toBe(4)
  })
})

test('Остаток для Mini App читается из того же счётчика, что и /status, даже при ответе 204', async ({ request }) => {
  const db = new Journal(':memory:')
  const limits = { personal: 1, total: 2 }
  const ask = assistant({ limits, model: 'test', baseUrl: 'https://example.invalid', key: 'offline' }, db)
  const server = createHttpServer(db, { mode: 'telegram', token }, ask)
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Нет адреса сервера')
    const url = 'http://127.0.0.1:' + address.port + '/api/state'
    const header = 'x-nextpin-ai-remaining'
    expect((await request.get(url)).headers()[header]).toBeUndefined()
    const headers = auth(71)
    const initial = await request.get(url, { headers })
    expect(initial.headers()[header]).toBe('1')
    const { revision } = await readState(initial)
    expect(ask.quota(71)).toBe(1)
    expect(db.reserveAnalysis(71, limits)).toBe(true)
    const same = await request.get(url + '?revision=' + revision, { headers })
    expect(same.status()).toBe(204)
    expect(same.headers()[header]).toBe('0')
    expect(ask.quota(71)).toBe(0)
    expect((await request.get(url, { headers: auth(72) })).headers()[header]).toBe('1')
    db.reserveAnalysis(72, limits)
    expect((await request.get(url, { headers: auth(73) })).headers()[header]).toBe('0')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    db.close()
  }
})

test('При исчерпанной квоте API выдаёт локальный разбор только владельцу дневника с согласием', async ({ request }) => {
  const db = new Journal(':memory:', () => ({ ...seed(), aiConsent: true }))
  const limits = { personal: 1, total: 3 }
  const ask = assistant({ limits, model: 'test', baseUrl: 'https://example.invalid', key: 'offline' }, db, async () =>
    JSON.stringify(['A', 'итог', 'цель']),
  )
  const server = createHttpServer(db, { mode: 'telegram', token }, ask)
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Нет адреса сервера')
    const url = 'http://127.0.0.1:' + address.port
    expect(await (await request.get(url)).text()).toContain('<meta name="qwen" content="1">')
    const data = { sessionId: 'demo-26', focus: 'summary' }
    const endpoint = url + '/api/ai'
    const headers = auth(99)
    expect((await request.post(endpoint, { data })).status()).toBe(401)
    db.reserveAnalysis(99, limits)
    const result = await request.post(endpoint, { data, headers })
    expect(result.status()).toBe(200)
    expect(result.headers()['x-nextpin-ai-remaining']).toBe('0')
    expect(await result.json()).toMatchObject({ sourceSessionIds: ['demo-26', 'demo-21'], provider: 'qwen' })
    expect((await request.post(endpoint, { headers, data: { ...data, sessionId: 'demo-now' } })).status()).toBe(422)
    const { revision } = db.read(99)
    db.commit(99, { revision, operationId: 'revoke', action: { type: 'consent', value: false } })
    expect((await request.post(endpoint, { headers, data: { ...data, localOnly: true } })).status()).toBe(403)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    db.close()
  }
})
