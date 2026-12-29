import { test, expect } from '@playwright/test'
import { emptyDiary } from '../src/state'

test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true, timezoneId: 'Europe/Moscow' })
test.beforeEach(async ({ page }) => {
  const diary = emptyDiary()
  for (const day of [-2, 5, 12, 19, 26]) {
    const startedAt = Date.UTC(2024, 5, day, 12)
    const stationId = 'chest-press'
    const set = { stationId, bodyKg: 80, reps: 10, effort: 'work' as const }
    diary.sessions.push({
      id: 's' + day,
      name: 'Грудь',
      stationIds: [stationId],
      startedAt,
      endedAt: startedAt + 120000,
      sets: [
        { ...set, id: 'warm' + day, kg: 70, at: startedAt + 30000, warmup: true },
        { ...set, id: 'work' + day, kg: 60, at: startedAt + 90000 },
      ],
    })
  }
  const startedAt = Date.UTC(2024, 5, 26, 15)
  diary.sessions.push({
    id: 'back',
    name: 'Спина',
    stationIds: ['pulldown'],
    startedAt,
    endedAt: startedAt + 120000,
    sets: [{ id: 'pull', stationId: 'pulldown', kg: 50, reps: 8, effort: 'work', bodyKg: 80, at: startedAt + 60000 }],
  })
  await page.clock.setFixedTime(new Date(Date.UTC(2024, 5, 27, 12)))
  await page.addInitScript((diary) => {
    localStorage.setItem('nextpin.v1.demo', JSON.stringify({ base: { revision: 1, diary }, pending: [] }))
  }, diary)
  await page.goto('/')
  await page.getByRole('tab', { name: 'Дневник' }).tap()
})

test('История · календарь фильтрует визиты и сохраняет итоги месяца', async ({ page }) => {
  const rows = page.locator('.np-history .np-log')
  const counts = page.locator('.np-totals strong')
  await expect(rows).toHaveCount(5)
  await expect(counts).toHaveText(['5', '5', '0'])
  const day = page.getByRole('button', { name: /26 июня.*тренировок 2/ })
  await day.tap()
  await expect(day).toHaveAttribute('aria-pressed', 'true')
  await expect(rows).toHaveCount(2)
  await expect(counts).toHaveText(['5', '5', '0'])
  await page.getByRole('button', { name: 'Весь месяц' }).tap()
  await expect(rows).toHaveCount(5)
  await page.getByRole('button', { name: 'Предыдущий месяц' }).tap()
  await expect(rows).toHaveCount(1)
  await rows.locator('summary').tap()
  await expect(rows.locator('.np-set').first()).toContainText('Разминка')
  await expect(rows.getByRole('button', { name: 'Изменить подход 1' })).toBeVisible()
  await page.getByRole('button', { name: 'Следующий месяц' }).tap()
  await expect(rows).toHaveCount(5)
  expect(await page.locator('.np-days').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
})

test('Сила · расчёт без разминки, смена группы и упражнения', async ({ page }) => {
  await page.getByText('Сила', { exact: true }).tap()
  await expect(page.locator('.np-records strong')).toHaveText(['60 кг', '80 кг'])
  await expect(page.locator('.np-comparison')).toContainText('Без изменений')
  await expect(page.getByRole('heading', { name: 'Возможный застой' })).toBeVisible()
  await page.getByRole('combobox', { name: 'Группа мышц' }).tap()
  await page.getByRole('option', { name: 'Трицепс', exact: true }).tap()
  await expect(page.locator('.np-bars strong')).toHaveText(['0', '0,5', '0,5', '0,5', '0,5', '0,5'])
  await page.getByRole('combobox', { name: 'Упражнение' }).tap()
  await page.getByRole('option', { name: /Тяга верхнего блока/ }).tap()
  await expect(page.locator('.np-comparison')).toContainText('Сравнение появится')
  await expect(page.locator('.np-records strong').first()).toHaveText('50 кг')
  await expect(page.locator('.np-plateau')).toContainText('1 из 4')
  expect(await page.locator('.np-weekly').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
})
