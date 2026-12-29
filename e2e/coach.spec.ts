import { expect, test, type Page } from '@playwright/test'
import { seed } from '../src/domain/seed'
import { apply } from '../src/state'
import { coachPlan, defaultCoach } from '../src/domain/coach'
import type { Diary } from '../src/model'

test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function open(page: Page) {
  await page.getByRole('tab', { name: 'Зал', exact: true }).tap()
  await button(page, 'Мои программы').tap()
  await page.getByRole('button', { name: /Персональный тренер/ }).tap()
}
async function pick(page: Page, label: string, name: string) {
  await page.getByRole('combobox', { name: label }).tap()
  await page.getByRole('option', { name, exact: true }).tap()
}
test('Недельный план, сохранение профиля, анализ и запуск с облегчённой нагрузкой', async ({ page }) => {
  const d = seed()
  d.sessions = d.sessions.filter((s) => s.endedAt)
  await page.addInitScript((d) => {
    const key = 'nextpin.v1.demo'
    if (!localStorage.getItem(key))
      localStorage.setItem(key, JSON.stringify({ base: { diary: d, revision: 1 }, pending: [] }))
  }, d)
  await page.goto('/')
  await open(page)
  await pick(page, 'Цель тренировок', 'Рост мышц')
  await pick(page, 'Дней в неделю', '2')
  await pick(page, 'Время занятия', '30 мин')
  await pick(page, 'Приоритетная группа', 'Грудь')
  await pick(page, 'Исключить упражнение', 'Жим от груди сидя')
  await button(page, 'Запомнить предпочтения').tap()
  await page.reload()
  await open(page)
  await expect(page.getByRole('combobox', { name: 'Цель тренировок' })).toHaveText('Рост мышц')
  await button(page, 'Неделя').tap()
  await expect(page.locator('.coach-week')).toContainText('Последние 7 дней')
  await button(page, 'Нагрузка').tap()
  await button(page, 'Включить на 7 дней').tap()
  await expect(button(page, 'Вернуть обычную нагрузку')).toBeVisible()
  await button(page, 'План').tap()
  await button(page, 'Составить план без ИИ').tap()
  await expect(page.locator('.coach-day')).toHaveCount(2)
  await expect(page.locator('.coach-day').first()).not.toContainText('Жим от груди сидя')
  await button(page, 'Сохранить план').tap()
  await expect(page.locator('.program-item')).toHaveCount(2)
  await button(page, 'Рабочие веса и подсказки').tap()
  await expect(page.locator('.coach-start')).toContainText('Облегчённая неделя')
  expect(await page.locator('.app-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await button(page, 'Начать тренировку').tap()
  await expect(page.locator('.exercise-body')).toContainText('Облегчённая неделя')
})
test('Тренер работает с выбранной Qwen только по кнопке и оставляет план черновиком до подтверждения', async ({
  page,
}) => {
  let d: Diary = { ...seed(), aiConsent: true, aiModel: 'qwen', coach: defaultCoach }
  d.sessions = d.sessions.filter((s) => s.endedAt)
  const plans = coachPlan(d, defaultCoach, Date.now())
  const requests: string[] = []
  let revision = 150
  await page.route('**/api/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.pathname === '/api/ai') {
      const { coach, localOnly, programId } = req.postDataJSON()
      expect(localOnly).toBe(true)
      if (coach === 'prepare') expect(programId).toBe(d.programs?.[0].id)
      requests.push(coach)
      return route.fulfill({
        json: {
          provider: 'qwen',
          answer: 'Подсказка по дневнику.',
          sourceSessionIds: [d.sessions.at(-1)!.id],
          ...(coach === 'plan' && { plan: plans }),
        },
      })
    }
    if (url.pathname === '/api/operation') {
      d = apply(d, req.postDataJSON().action)
      revision++
    } else if (url.search) return route.fulfill({ status: 204 })
    return route.fulfill({ json: { diary: d, revision } })
  })
  await page.route('http://127.0.0.1:4173/', async (route) => {
    const response = await route.fetch()
    return route.fulfill({
      response,
      body: (await response.text()).replace(
        '<head>',
        '<head><meta name="mode" content="telegram"><meta name="assistant" content="gigachat"><meta name="qwen" content="1">',
      ),
    })
  })
  await page.addInitScript(() =>
    Object.assign(window, {
      Telegram: {
        WebApp: {
          ready() {},
          expand() {},
          initData: new URLSearchParams({ user: JSON.stringify({ id: 39 }) }).toString(),
        },
      },
    }),
  )
  await page.goto('/')
  await open(page)
  expect(requests).toEqual([])
  await button(page, 'Подобрать план · Qwen').tap()
  await expect(page.locator('.coach-day')).toHaveCount(3)
  expect(d.programs ?? []).toHaveLength(0)
  await button(page, 'Сохранить план').tap()
  await expect.poll(() => d.programs?.length).toBe(3)
  await button(page, 'Рабочие веса и подсказки').tap()
  await button(page, 'Совет перед стартом · Qwen').tap()
  await expect(page.locator('.coach-start')).toContainText('Подсказка по дневнику.')
  await button(page, 'Неделя').tap()
  await button(page, 'Разобрать неделю · Qwen').tap()
  await expect(page.locator('.coach-week')).toContainText('Подсказка по дневнику.')
  expect(requests).toEqual(['plan', 'prepare', 'week'])
  await button(page, 'Настройки').tap()
  const toggle = page.getByRole('switch', { name: 'Отчёт за неделю в Telegram' })
  await expect(toggle).not.toBeChecked()
  await toggle.tap()
  await expect.poll(() => d.weeklyReport).toBe(true)
})
