import { expect, test } from '@playwright/test'
import { emptyDiary } from '../src/state'

test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true, timezoneId: 'Europe/Moscow' })

test('Активность · цель конкретного месяца, серии, сравнение и сброс на узком экране', async ({ page }) => {
  const diary = emptyDiary()
  for (const day of [-3, 2, 9, 16]) {
    const startedAt = Date.UTC(2026, 5, day, 12)
    const stationId = 'pulldown'
    diary.sessions.push({
      id: 's' + day,
      name: 'Спина',
      startedAt,
      endedAt: startedAt + 120000,
      stationIds: [stationId],
      sets: [{ id: 'w' + day, stationId, at: startedAt + 60000, kg: 50, reps: 10, effort: 'work', bodyKg: 0 }],
    })
  }
  await page.clock.setFixedTime(new Date(Date.UTC(2026, 5, 18, 12)))
  await page.addInitScript((diary) => {
    const key = 'nextpin.v1.demo'
    if (!localStorage.getItem(key))
      localStorage.setItem(key, JSON.stringify({ base: { diary, revision: 1 }, pending: [] }))
  }, diary)
  const history = page.getByRole('tab', { name: 'Дневник' })
  const panel = page.getByRole('region', { name: 'Активность', exact: true })
  const goal = panel.getByRole('combobox', { name: 'Цель на месяц' })
  await page.goto('/')
  await history.tap()
  await panel.getByRole('button', { name: 'Цель на месяц и серии' }).tap()
  await goal.tap()
  await page.getByRole('option', { name: '3', exact: true }).tap()
  await expect(panel).toContainText('Цель выполнена · 3 из 3')
  await expect(panel.locator('.np-streaks strong')).toHaveText(['4', '4'])
  await expect(panel.locator('tbody tr').first().locator('td')).toHaveText(['0', '3'])
  await panel.getByRole('button', { name: 'Неделя' }).tap()
  await expect(panel.locator('tbody tr').first().locator('td')).toHaveText(['1', '1'])
  await page.getByRole('button', { name: 'Предыдущий месяц' }).tap()
  await expect(goal).toHaveText('Без цели')
  await page.reload()
  await history.tap()
  await panel.getByRole('button', { name: /Цель выполнена/ }).tap()
  await expect(goal).toHaveText('3')
  await goal.tap()
  await page.getByRole('option', { name: 'Без цели' }).tap()
  await expect(goal).toHaveText('Без цели')
  expect(await page.locator('.app-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
})
