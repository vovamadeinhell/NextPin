import { expect, test, type Page } from '@playwright/test'
import { seed } from '../src/domain/seed'
import { apply } from '../src/state'

async function withAssistant(page: Page, consent = false, budget?: { remaining: number }) {
  const headers = (): Record<string, string> => (budget ? { 'X-NextPin-AI-Remaining': String(budget.remaining) } : {})
  let diary = { ...seed(), aiConsent: consent }
  let revision = 120
  const requests: { sessionId: string; focus: string; text?: string }[] = []
  let allowConsent!: () => void
  const pause = new Promise<void>((resolve) => {
    allowConsent = resolve
  })
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/api/ai') {
      const data = request.postDataJSON()
      requests.push(data)
      expect(diary.aiConsent).toBe(true)
      expect(diary.sessions.some((s) => s.id === data.sessionId && s.endedAt && s.sets.length)).toBe(true)
      if (data.focus === 'next' && !data.text) {
        return route.fulfill({ status: 429, json: { error: 'Суточный лимит GigaChat исчерпан.' } })
      }
      if (budget) budget.remaining--
      const answer = data.text
        ? 'Ответ на ваш вопрос.'
        : data.focus === 'progress'
          ? 'В жиме удалось сделать больше повторов.'
          : 'В жиме удержали рабочий вес.'
      return route.fulfill({ headers: headers(), json: { answer, sourceSessionIds: [data.sessionId] } })
    }
    if (url.pathname === '/api/operation') {
      const { action } = request.postDataJSON()
      if (action.type === 'consent' && action.value) await pause
      diary = apply(diary, action)
      revision++
    } else if (url.search) return route.fulfill({ status: 204, headers: headers() })
    return route.fulfill({ headers: headers(), json: { diary, revision } })
  })
  await page.route('http://127.0.0.1:4173/', async (route) => {
    const response = await route.fetch()
    const body = (await response.text()).replace(
      '<head>',
      '<head><meta name="mode" content="telegram"><meta name="assistant" content="gigachat">',
    )
    return route.fulfill({ response, body })
  })
  await page.addInitScript(() => {
    Object.assign(window, {
      Telegram: {
        WebApp: {
          ready() {},
          expand() {},
          initData: new URLSearchParams({ user: JSON.stringify({ id: 328 }) }).toString(),
        },
      },
    })
  })
  await page.goto('/')
  await page.getByRole('slider').press('End')
  await expect(page.locator('h1')).toHaveText('Тренировка завершена')
  await expect(page.locator('.sync-pending')).toHaveCount(0)
  await expect(page.locator('.exercise-review')).toContainText('В следующий раз')
  expect(requests).toEqual([])
  return { requests, allowConsent }
}

test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true })

test('Разбор по кнопке ждёт согласия, повторно использует ответы и не мешает тренировке при лимите', async ({
  page,
}) => {
  const { requests, allowConsent } = await withAssistant(page)
  const ask = page.getByRole('button', { name: 'Разобрать тренировку' })
  await expect(ask).toBeInViewport({ ratio: 1 })
  const dialog = page.getByRole('alertdialog')
  await ask.tap()
  await expect(dialog).toContainText('Cloud.ru')
  await dialog.getByRole('button', { name: 'Отмена' }).tap()
  await expect(dialog).toHaveCount(0)
  expect(requests).toEqual([])
  await ask.tap()
  await dialog.getByRole('button', { name: 'Разрешить и разобрать' }).tap()
  await expect(page.locator('.analysis')).toContainText('Жду сохранения')
  expect(requests).toEqual([])
  allowConsent()
  await expect(page.locator('.analysis')).toContainText('удержали рабочий вес')
  expect(requests).toEqual([{ sessionId: 'demo-now', focus: 'summary' }])
  const choice = (name: string) => page.getByRole('button', { name, exact: true })
  await choice('Где прогресс?').tap()
  await expect(page.locator('.analysis')).toContainText('больше повторов')
  await choice('Итог').tap()
  await expect(page.locator('.analysis')).toContainText('удержали рабочий вес')
  expect(requests.length).toBe(2)
  await choice('Свой вопрос').tap()
  await page.getByLabel('Вопрос по этой тренировке').fill('Что получилось лучше?')
  await choice('Спросить').tap()
  await expect(page.locator('.analysis')).toContainText('Ответ на ваш вопрос.')
  expect(requests[2]).toEqual({ sessionId: 'demo-now', focus: 'summary', text: 'Что получилось лучше?' })
  await choice('Что дальше?').tap()
  await expect(page.locator('.analysis')).toContainText('Суточный лимит')
  await expect(page.locator('.exercise-review')).toContainText('Жим от груди')
  expect(await page.locator('.app-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await choice('Итог').tap()
  await choice('Настройки').tap()
  await page.getByRole('switch', { name: /Разрешаю передачу/ }).tap()
  await choice('Закрыть настройки').tap()
  await expect(ask).toBeVisible()
  await expect(page.locator('.analysis')).not.toContainText('удержали рабочий вес')
  expect(requests.length).toBe(4)
})

test('История запрашивает только выбранную запись, переходы и открытие итогов не тратят запросы', async ({ page }) => {
  const { requests } = await withAssistant(page, true)
  await page.getByRole('tab', { name: 'Дневник' }).tap()
  const history = page.locator('.np-log')
  await expect(history.first()).toBeVisible()
  const month = page.getByRole('combobox', { name: 'Месяц тренировок' })
  await month.tap()
  const previous = page.getByRole('listbox').getByRole('option').nth(1)
  const title = await previous.innerText()
  await previous.tap()
  await expect(month).toHaveAttribute('aria-expanded', 'false')
  await expect(month).toHaveAttribute('data-value', title.trim())
  const entry = history.nth(1)
  await entry.locator('summary').tap()
  const ask = entry.getByRole('button', { name: 'Разобрать тренировку' })
  await expect(ask).toBeVisible()
  expect(requests).toEqual([])
  await ask.tap()
  await expect(entry).toContainText('удержали рабочий вес')
  expect(requests).toHaveLength(1)
  expect(requests[0].sessionId).not.toBe('demo-now')
  await entry.locator('summary').tap()
  await entry.locator('summary').tap()
  await expect(entry.locator('.analysis')).toContainText('удержали рабочий вес')
  await page.getByRole('tab', { name: 'Тренировка' }).tap()
  await expect(page.getByRole('button', { name: 'Разобрать тренировку' })).toBeVisible()
  expect(requests).toHaveLength(1)
})

test('Разбор отличает таймаут, отказ Cloud.ru и проверку источников без самоповтора', async ({ page }) => {
  await withAssistant(page, true)
  const failures = ['timeout', 'access', 'invalid', 'unsafe', 'quota']
  let calls = 0
  await page.route('**/api/ai', (route) => {
    const code = failures[calls++]
    return route.fulfill({
      status: code === 'timeout' ? 504 : code === 'quota' ? 429 : 502,
      json: { code, error: 'private cloud message' },
    })
  })
  const panel = page.locator('.analysis')
  for (const [i, expected] of [
    'не успел ответить',
    'отклонил доступ',
    'проверку формата',
    'проверку рекомендаций',
    'Суточный лимит',
  ].entries()) {
    await panel.getByRole('button', { name: i ? 'Повторить запрос' : 'Разобрать тренировку' }).tap()
    await expect(panel).toContainText(expected)
    await expect(panel).not.toContainText('private cloud message')
    if (failures[i] === 'invalid' || failures[i] === 'unsafe') {
      await expect(panel).toContainText('По записям NextPin')
      await expect(panel).toContainText('Рабочих подходов — 2, повторов — 22')
      await expect(panel).toContainText(/Объём — 1\s?260 кг/)
      await expect(panel).toContainText('расходует ещё одну попытку')
      await expect(panel).not.toContainText('Ответ от GigaChat')
    }
    await expect(page.locator('.exercise-review')).toContainText('В следующий раз')
    expect(calls).toBe(i + 1)
  }
  await expect(panel.getByRole('button', { name: 'Повторить запрос' })).toHaveCount(0)
})

test('Нулевой остаток виден до согласия в итогах, истории и настройках. Обновление лимита не требует изменения дневника', async ({
  page,
}) => {
  const budget = { remaining: 0 }
  const { requests } = await withAssistant(page, false, budget)
  const unavailable = async () => {
    const panel = page.locator('.analysis')
    await expect(panel).toContainText('Суточный лимит')
    await expect(panel).toContainText('03:00 мск')
    await expect(panel).not.toContainText('1 запрос')
    await expect(panel.getByRole('button')).toHaveCount(0)
  }
  await unavailable()
  await page.getByRole('button', { name: 'Настройки' }).tap()
  await expect(page.locator('.settings')).toContainText('Суточный лимит')
  await page.getByRole('button', { name: 'Закрыть настройки' }).tap()
  await page.getByRole('tab', { name: 'Дневник' }).tap()
  await page.getByText('История', { exact: true }).tap()
  await page.locator('.np-log summary').first().tap()
  await unavailable()
  budget.remaining = 6
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.getByRole('button', { name: 'Разобрать тренировку' })).toBeVisible()
  await expect(page.locator('.analysis')).toContainText('· 6')
  expect(requests).toEqual([])
})

test('Последний запрос сохраняет доступ к ответу и вопросу без ИИ, но скрывает платные действия', async ({ page }) => {
  const { requests } = await withAssistant(page, true, { remaining: 1 })
  await page.getByRole('button', { name: 'Разобрать тренировку' }).tap()
  const panel = page.locator('.analysis')
  await expect(panel).toContainText('удержали рабочий вес')
  await expect(panel).toContainText('Суточный лимит')
  await expect(panel.getByRole('button', { name: /Где прогресс|Что дальше|Повторить запрос/ })).toHaveCount(0)
  await expect(panel.getByRole('button', { name: 'Свой вопрос' })).toBeEnabled()
  await expect(panel).toContainText('без ИИ')
  await panel.getByRole('button', { name: 'Итог' }).tap()
  await page.getByRole('button', { name: 'Настройки' }).tap()
  await expect(page.locator('.settings')).toContainText('03:00 мск')
  await expect(page.locator('.settings textarea')).toHaveCount(0)
  expect(requests).toHaveLength(1)
})
