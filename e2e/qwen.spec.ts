import { expect, test, type Page } from '@playwright/test'
import { assistant } from '../server/assistant'
import { seed } from '../src/domain/seed'
import { apply } from '../src/state'

test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true })

async function openReview(page: Page, remaining: number, consent = true, initial = seed()) {
  const state = { remaining, fallback: true, refreshOnConsent: false, qwenAvailable: true }
  const requests: { sessionId?: string; focus?: string; text?: string; localOnly?: boolean }[] = []
  let diary = { ...initial, aiConsent: consent }
  let revision = 120
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const headers = () => ({ 'X-NextPin-AI-Remaining': String(state.remaining) })
    if (url.pathname === '/api/ai') {
      const data = request.postDataJSON()
      requests.push(data)
      expect(diary.aiConsent).toBe(true)
      return route.fulfill({
        headers: headers(),
        json: {
          answer: state.fallback ? 'В жиме прибавили повторы.' : 'В жиме сохранили рабочий вес.',
          sourceSessionIds: [data.sessionId ?? 'demo-now'],
          ...(state.fallback && { provider: 'qwen' }),
        },
      })
    }
    if (url.pathname === '/api/operation') {
      const { action } = request.postDataJSON()
      if (state.refreshOnConsent && action.type === 'consent') state.remaining = 5
      diary = apply(diary, action)
      revision++
    } else if (url.search) return route.fulfill({ status: 204, headers: headers() })
    return route.fulfill({ headers: headers(), json: { diary, revision } })
  })
  await page.route('http://127.0.0.1:4173/', async (route) => {
    const response = await route.fetch()
    const meta =
      '<meta name="assistant" content="gigachat">' + (state.qwenAvailable ? '<meta name="qwen" content="1">' : '')
    const body = (await response.text()).replace('<head>', '<head><meta name="mode" content="telegram">' + meta)
    return route.fulfill({ response, body })
  })
  await page.addInitScript(() => {
    Object.assign(window, {
      Telegram: {
        WebApp: {
          ready() {},
          expand() {},
          initData: new URLSearchParams({ user: JSON.stringify({ id: 337 }) }).toString(),
        },
      },
    })
  })
  await page.goto('/')
  await page.getByRole('slider').press('End')
  await expect(page.locator('h1')).toHaveText('Тренировка завершена')
  await expect(page.locator('.sync-pending')).toHaveCount(0)
  expect(requests).toEqual([])
  return { panel: page.locator('.analysis'), requests, state, read: () => diary }
}

async function selectModel(page: Page, name: string) {
  const picker = page.getByRole('combobox', { name: 'Модель ИИ' })
  await picker.tap()
  const option = page.getByRole('option', { name, exact: true })
  await expect(option).toBeInViewport()
  await option.tap()
  await expect(picker).toHaveText(name)
  await expect(page.locator('.sync-pending')).toHaveCount(0)
  expect(await page.locator('.app-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
}

test('Свой вопрос из дневника получает числа выбранной тренировки и сбрасывается при правке подхода', async ({
  page,
}) => {
  const initial = seed()
  initial.aiModel = 'qwen'
  const active = initial.sessions.at(-1)!
  active.sets = [{ ...active.sets[1], stationId: 'shoulder-press', kg: 25, reps: 10 }]
  const { read, requests } = await openReview(page, 0, true, initial)
  await page.getByRole('tab', { name: 'Дневник' }).tap()
  await page.getByText('История', { exact: true }).tap()
  const entry = page.locator('.np-log').first()
  await entry.locator('summary').tap()
  const panel = entry.locator('.analysis')
  const button = (name: string) => panel.getByRole('button', { name, exact: true })
  await button('Разобрать с Qwen').tap()
  await expect(panel).toContainText('Ответ от Qwen')
  const ask = assistant({ baseUrl: 'https://example.invalid', key: 'fake', model: 'fake' }, undefined, async () => {
    throw Error('Запрос по записанным числам не требует модели')
  })
  await page.route('**/api/ai', async (route) => {
    const question = route.request().postDataJSON()
    expect(question.sessionId).toBe(active.id)
    expect(question.localOnly).toBe(true)
    requests.push(question)
    const json = await ask(337, read(), question)
    return route.fulfill({ json })
  })
  const askFact = async (text: string, answer: string) => {
    await button('Свой вопрос').tap()
    await panel.getByLabel('Вопрос по этой тренировке').fill(text)
    await button('Спросить').tap()
    const result = panel.locator('.review-response')
    await expect(result).toContainText(answer)
    await expect(result).toContainText('Ответ от NextPin')
    expect(requests.at(-1)?.text).toBe(text)
  }
  await askFact('Сколько подходов и какой общий объём в этой тренировке?', '250 кг')
  await askFact('Какой вес и сколько повторов в единственном рабочем подходе?', '25 кг × 10')
  await entry.getByRole('button', { name: 'Изменить подход 1' }).tap()
  await page.locator('.set-editor').getByRole('combobox', { name: 'Повторы', exact: true }).tap()
  await page.locator('.picker-panel').getByRole('option', { name: '9', exact: true }).tap()
  await page.getByRole('button', { name: 'Сохранить', exact: true }).tap()
  await expect(entry.locator('.np-set').first()).toContainText('25 кг × 9')
  await expect(panel).not.toContainText('25 кг × 10')
  await expect(button('Разобрать с Qwen')).toBeVisible()
  expect(requests).toHaveLength(3)
})

test('Повтор ждёт Retry-After, при этом доступны сохранённый итог и новый вопрос', async ({ page }) => {
  await page.clock.install()
  const { panel, requests } = await openReview(page, 0)
  const button = (name: string) => panel.getByRole('button', { name, exact: true })
  await button('Разобрать с Qwen').tap()
  await expect(panel).toContainText('Ответ от Qwen')
  let attempts = 0
  await page.route('**/api/ai', async (route) => {
    const question = route.request().postDataJSON()
    if (question.text) {
      requests.push(question)
      return route.fulfill({
        json: { provider: 'nextpin', answer: '2 рабочих подхода.', sourceSessionIds: [question.sessionId] },
      })
    }
    attempts++
    return route.fulfill({
      headers: { 'Retry-After': '20' },
      status: attempts === 1 ? 502 : 429,
      json: attempts === 1 ? { code: 'localUnavailable' } : { error: 'Повторите позже.' },
    })
  })
  await button('Где прогресс?').tap()
  const retry = panel.getByRole('button', { name: /Повторить запрос/ })
  await expect(panel).toContainText('Qwen сейчас недоступна')
  await expect(retry).toBeDisabled()
  await expect(retry).toHaveText(/через \d+ с/)
  await button('Итог').tap()
  await expect(panel).toContainText('Ответ от Qwen')
  await expect(button('Где прогресс?')).toBeDisabled()
  await expect(panel).toContainText('Повтор запроса через')
  await button('Где прогресс?').evaluate((node) => (node as HTMLButtonElement).click())
  expect(attempts).toBe(1)
  await page.clock.fastForward(21000)
  await expect(button('Где прогресс?')).toBeEnabled()
  expect(attempts).toBe(1)
  await button('Где прогресс?').tap()
  await expect(panel).toContainText('5 запросов к ИИ за минуту')
  await expect(retry).toBeDisabled()
  await expect(button('Итог')).toBeEnabled()
  await expect(button('Свой вопрос')).toBeEnabled()
  expect(await page.locator('.app-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await button('Свой вопрос').tap()
  await panel.getByLabel('Вопрос по этой тренировке').fill('Сколько подходов?')
  await button('Спросить').tap()
  await expect(panel).toContainText('Ответ от NextPin')
  await button('Итог').tap()
  await expect(panel).toContainText('Ответ от Qwen')
  await expect(button('Где прогресс?')).toBeDisabled()
  await expect(panel).not.toContainText('Сколько подходов?')
  expect(requests).toHaveLength(2)
  expect(attempts).toBe(2)
})

test('Выбор в настройках сохраняется после перезапуска, меняет разбор и сбрасывает старый ответ', async ({ page }) => {
  const { requests, state } = await openReview(page, 3)
  const settings = page.locator('.settings')
  const open = page.getByRole('button', { name: 'Настройки', exact: true })
  const close = page.getByRole('button', { name: 'Закрыть настройки' })
  const picker = page.getByRole('combobox', { name: 'Модель ИИ' })
  await open.tap()
  await expect(picker).toHaveText('Авто')
  await expect(settings).toContainText('В приоритете GigaChat')
  await selectModel(page, 'Qwen')
  await settings.getByLabel('Вопрос по дневнику или заметка').fill('Мой прогресс?')
  await settings.getByRole('button', { name: 'Спросить Qwen' }).tap()
  await expect(settings).toContainText('Ответ от Qwen')
  expect(requests).toEqual([{ text: 'Мой прогресс?', localOnly: true }])
  await page.reload()
  await open.tap()
  await expect(picker).toHaveText('Qwen')
  await close.tap()
  await page.getByRole('tab', { name: 'Дневник' }).tap()
  await page.getByText('История', { exact: true }).tap()
  const entry = page.locator('.np-log').first()
  await entry.locator('summary').tap()
  await entry.getByRole('button', { name: 'Разобрать с Qwen' }).tap()
  await expect(entry).toContainText('Ответ от Qwen')
  expect(requests[1]).toEqual({ sessionId: 'demo-now', focus: 'summary', localOnly: true })
  await open.tap()
  state.fallback = false
  await selectModel(page, 'GigaChat')
  await close.tap()
  await expect(entry.locator('.analysis')).toBeVisible()
  await expect(entry).not.toContainText('Ответ от Qwen')
  await entry.getByRole('button', { name: 'Разобрать с GigaChat' }).tap()
  await expect(entry).toContainText('Ответ от GigaChat')
  expect(requests[2]).toEqual({ sessionId: 'demo-now', focus: 'summary' })
  await open.tap()
  await selectModel(page, 'Авто')
  await settings.getByLabel('Вопрос по дневнику или заметка').fill('Как изменились веса?')
  await settings.getByRole('button', { name: 'Отправить' }).tap()
  await expect(settings).toContainText('Ответ от GigaChat')
  expect(requests.slice(3)).toEqual([{ text: 'Как изменились веса?' }])
})

test('Явный выбор не включает согласие и не подменяет недоступную модель', async ({ page }) => {
  const { state, requests } = await openReview(page, 0, false)
  const open = page.getByRole('button', { name: 'Настройки', exact: true })
  const settings = page.locator('.settings')
  await open.tap()
  await selectModel(page, 'GigaChat')
  await expect(settings).toContainText('Суточный лимит GigaChat')
  await expect(settings.getByRole('switch', { name: /Разрешаю передачу/ })).not.toBeChecked()
  await selectModel(page, 'Qwen')
  await expect(settings).toContainText('без обращения в облако')
  await expect(settings.getByRole('switch', { name: /Разрешаю анализ/ })).not.toBeChecked()
  state.qwenAvailable = false
  state.remaining = 5
  await page.reload()
  await open.tap()
  await expect(settings).toContainText('Qwen сейчас недоступна')
  await selectModel(page, 'Авто')
  await expect(settings).toContainText('Осталось запросов сегодня · 5')
  expect(requests).toEqual([])
})

test('При нуле запросов предлагает Qwen, ждёт согласия и даёт задать вопросы в итогах и настройках', async ({
  page,
}) => {
  const { panel, requests } = await openReview(page, 0, false)
  await expect(panel).toContainText('Лимит GigaChat исчерпан')
  await expect(panel).not.toContainText('1 запрос')
  await panel.getByRole('button', { name: 'Разобрать с Qwen' }).tap()
  const consent = page.getByRole('alertdialog')
  await expect(consent).toContainText('Cloud.ru')
  await expect(consent).toContainText('Qwen на сервере бота')
  expect(requests).toEqual([])
  await consent.getByRole('button', { name: 'Разрешить и разобрать' }).tap()
  await expect(panel).toContainText('Ответ от Qwen')
  expect(requests).toEqual([{ sessionId: 'demo-now', focus: 'summary', localOnly: true }])
  await panel.getByRole('button', { name: 'Свой вопрос' }).tap()
  await page.getByLabel('Вопрос по этой тренировке').fill('Что изменилось?')
  await panel.getByRole('button', { name: 'Спросить' }).tap()
  await expect(panel.locator('.review-response')).toContainText('Что изменилось?')
  await expect(panel).toContainText('Ответ от Qwen')
  expect(requests[1]).toEqual({ sessionId: 'demo-now', focus: 'summary', text: 'Что изменилось?', localOnly: true })
  await page.getByRole('button', { name: 'Настройки' }).tap()
  const settings = page.locator('.settings')
  await expect(settings).toContainText('без обращения в облако')
  await settings.getByLabel('Вопрос по дневнику или заметка').fill('Мой прогресс?')
  await settings.getByRole('button', { name: 'Спросить Qwen' }).tap()
  await expect(settings).toContainText('Ответ от Qwen')
  expect(requests[2]).toEqual({ text: 'Мой прогресс?', localOnly: true })
  expect(await page.locator('.app-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
})

test('При сбое сохраняет источник ответа Qwen и отличает его от нового ответа GigaChat', async ({ page }) => {
  const { panel, requests, state } = await openReview(page, 3)
  await panel.getByRole('button', { name: 'Разобрать тренировку' }).tap()
  await expect(panel).toContainText('Ответ от Qwen')
  state.fallback = false
  state.remaining = 2
  await panel.getByRole('button', { name: 'Где прогресс?' }).tap()
  await expect(panel).toContainText('Ответ от GigaChat')
  state.remaining = 0
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(panel).toContainText('Лимит GigaChat исчерпан')
  await expect(panel).toContainText('Ответ от GigaChat')
  await panel.getByRole('button', { name: 'Итог' }).tap()
  await expect(panel).toContainText('Ответ от Qwen')
  expect(requests).toEqual([
    { sessionId: 'demo-now', focus: 'summary' },
    { sessionId: 'demo-now', focus: 'progress' },
  ])
  expect(await page.locator('.app-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
})

test('Запрос из истории остаётся локальным, если при сохранении согласия обновился лимит', async ({ page }) => {
  const { requests, state } = await openReview(page, 0, false)
  state.refreshOnConsent = true
  await page.getByRole('tab', { name: 'Дневник' }).tap()
  await page.getByText('История', { exact: true }).tap()
  const entry = page.locator('.np-log').first()
  await entry.locator('summary').tap()
  await expect(entry).not.toContainText('1 запрос')
  await entry.getByRole('button', { name: 'Разобрать с Qwen' }).tap()
  const consent = page.getByRole('alertdialog')
  await expect(consent).toContainText('Qwen на сервере бота')
  await expect(consent).toContainText('Cloud.ru')
  await consent.getByRole('button', { name: 'Разрешить и разобрать' }).tap()
  await expect(entry).toContainText('Ответ от Qwen')
  await expect(entry).toContainText('Осталось сегодня · 5')
  expect(requests).toEqual([{ sessionId: 'demo-now', focus: 'summary', localOnly: true }])
})

test('Выбор Qwen сохраняется, если лимит обновился при открытом диалоге согласия', async ({ page }) => {
  const { panel, requests, state } = await openReview(page, 0, false)
  await panel.getByRole('button', { name: 'Разобрать с Qwen' }).tap()
  const consent = page.getByRole('alertdialog')
  await expect(consent).toBeVisible()
  state.remaining = 4
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(panel).toContainText('Осталось сегодня · 4')
  await consent.getByRole('button', { name: 'Разрешить и разобрать' }).tap()
  await expect(panel).toContainText('Ответ от Qwen')
  expect(requests).toEqual([{ sessionId: 'demo-now', focus: 'summary', localOnly: true }])
})

test('При ручном GigaChat с нулём запросов NextPin бесплатно отвечает по записям, даже если лимит обновился', async ({
  page,
}) => {
  const initial = seed()
  initial.aiModel = 'gigachat'
  const session = initial.sessions.at(-1)!
  session.sets = [{ ...session.sets[1], kg: 25, reps: 10 }]
  const { panel, state, read, requests } = await openReview(page, 0, true, initial)
  const ask = assistant({ baseUrl: 'https://example.invalid', key: 'fake', model: 'fake' })
  await page.route('**/api/ai', async (route) => {
    const q = route.request().postDataJSON()
    expect(q.factsOnly).toBe(true)
    expect(q.localOnly).toBeUndefined()
    requests.push(q)
    const result = await ask(337, read(), q)
    return route.fulfill({ json: result })
  })
  const button = (name: string) => panel.getByRole('button', { name, exact: true })
  await expect(panel).toContainText('Суточный лимит')
  await expect(button('Разобрать с GigaChat')).toHaveCount(0)
  await button('Свой вопрос').tap()
  await panel.getByLabel('Вопрос по этой тренировке').fill('Сколько подходов и какой объём?')
  await button('Спросить').tap()
  await expect(panel).toContainText('1 рабочий подход. Общий объём — 250 кг')
  await expect(panel).toContainText('Ответ от NextPin')
  await button('Свой вопрос').tap()
  await panel.getByLabel('Вопрос по этой тренировке').fill('Какой вес брать в следующий раз?')
  state.remaining = 5
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(panel).toContainText('Осталось сегодня · 5')
  await button('Спросить').tap()
  await expect(panel).toContainText('Без ИИ могу посчитать')
  expect(requests).toHaveLength(2)
})

for (const delayed of [false, true]) {
  for (const action of ['изменение', 'удаление']) {
    test(
      'Другая тренировка · ' +
        action +
        ' источника отменяет ' +
        (delayed ? 'запоздалый' : 'готовый') +
        ' ответ без нового запроса',
      async ({ page }) => {
        const now = Date.UTC(2026, 10, 19, 12)
        await page.clock.install({ time: new Date(now) })
        const initial = seed(now)
        initial.aiModel = 'qwen'
        const active = initial.sessions.at(-1)!
        const source = {
          ...active,
          id: 'source',
          name: 'Прошлая',
          startedAt: now - 86400000,
          endedAt: now - 86000000,
          sets: [{ ...active.sets[1], id: 'source-set', at: now - 86100000 }],
        }
        initial.sessions = [source, active]
        const { requests, read } = await openReview(page, 0, true, initial)
        let release!: () => void
        const hold = new Promise<void>((resolve) => {
          release = resolve
        })
        await page.route('**/api/ai', async (route) => {
          const q = route.request().postDataJSON()
          requests.push(q)
          if (delayed) await hold
          await route.fulfill({
            json: { provider: 'qwen', answer: 'Сравнение по прошлой записи', sourceSessionIds: [active.id, source.id] },
          })
        })
        await page.getByRole('button', { name: 'Разобрать с Qwen' }).tap()
        await expect.poll(() => requests.length).toBe(1)
        if (!delayed) await expect(page.locator('.analysis')).toContainText('Сравнение по прошлой записи')
        await page.getByRole('tab', { name: 'Дневник' }).tap()
        await page.getByText('История', { exact: true }).tap()
        const row = page.locator('.np-log').nth(1)
        await row.locator('summary').tap()
        if (action === 'удаление') {
          await row.getByRole('button', { name: 'Удалить тренировку', exact: true }).tap()
          await page.getByRole('alertdialog').getByRole('button', { name: 'Удалить', exact: true }).tap()
          await expect.poll(() => read().sessions.length).toBe(1)
        } else {
          await row.getByRole('button', { name: 'Изменить подход 1' }).tap()
          await page.locator('.set-editor').getByRole('combobox', { name: 'Усилие', exact: true }).tap()
          await page.locator('.picker-panel').getByRole('option', { name: 'Дискомфорт', exact: true }).tap()
          await page.getByRole('button', { name: 'Сохранить', exact: true }).tap()
          await expect.poll(() => read().sessions[0].sets[0].effort).toBe('pain')
        }
        await page.locator('.np-log').first().locator('summary').tap()
        const panel = page.locator('.np-log').first().locator('.analysis')
        if (delayed) await expect(panel).toContainText('Сравниваю подходы')
        release()
        await expect(panel.getByRole('button', { name: 'Разобрать с Qwen' })).toBeVisible()
        await expect(panel).not.toContainText('Сравнение по прошлой записи')
        expect(requests).toHaveLength(1)
      },
    )
  }
}
