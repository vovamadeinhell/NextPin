import { expect, test } from '@playwright/test'
import { seed } from '../src/domain/seed'
import type { Diary } from '../src/model'

// Keep every row in the same calendar month, including near a local date boundary.
const now = Date.UTC(2026, 5, 18, 12)
const diary = seed(now)
const saved = diary.sessions.filter((s) => s.endedAt).at(-1)!
diary.sessions = [
  saved,
  ...['first', 'second'].map((id, i) => ({
    id,
    name: 'Тест ' + (i + 1),
    stationIds: ['leg-press'],
    sets: [],
    startedAt: now + i * 120000,
    endedAt: now + i * 120000 + 45000,
  })),
]

test.use({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true })
test.beforeEach(async ({ page }) => {
  await page.addInitScript((diary) => {
    const key = 'nextpin.v1.demo'
    if (!localStorage.getItem(key)) {
      localStorage.setItem(key, JSON.stringify({ base: { revision: 1, diary }, pending: [] }))
    }
  }, diary)
  await page.goto('/')
})

test('Зал · выбор без запуска, явный старт и отмена после удаления последнего подхода', async ({ page }) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('alertdialog')
  const selectStation = async () => {
    await page.getByRole('combobox', { name: 'Поиск по залу' }).fill('жим ногами')
    await page.getByRole('option', { name: /Жим ногами под 45/ }).tap()
    await expect(dialog).toContainText('Начать тренировку?')
    await expect(dialog).toContainText('Жим ногами под 45')
  }
  await page.getByRole('tab', { name: 'Зал' }).tap()
  await selectStation()
  await button('Отмена').tap()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('h1')).toHaveText('Мой зал')
  await expect(button('Начать тренировку')).toBeVisible()
  await selectStation()
  await button('Начать').tap()
  await expect(page.locator('h1')).toContainText('Жим ногами под 45')
  await expect(button('Отменить тренировку')).toBeVisible()
  await expect(page.locator('.finish-slide')).toHaveCount(0)
  await button('Записать подход').tap()
  await expect(button('Отменить тренировку')).toHaveCount(0)
  await expect(page.locator('.finish-slide')).toBeVisible()
  await button('Удалить подход 1').tap()
  await button('Отменить тренировку').tap()
  await expect(dialog).toContainText('Отменить тренировку?')
  await button('Убрать').tap()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.finished h2').first()).toContainText(saved.name)
  await page.reload()
  await expect(page.locator('.finished h2').first()).toContainText(saved.name)
  await page.getByRole('tab', { name: 'Дневник' }).tap()
  await expect(page.locator('.np-history .np-log')).toHaveCount(3)
})

test('История · удаление одной пустой записи с подтверждением и защита непустой', async ({ page }) => {
  const rows = page.locator('.np-history .np-log')
  const first = rows.filter({ hasText: 'Тест 1' })
  const dialog = page.getByRole('alertdialog')
  const remove = first.getByRole('button', { name: 'Удалить пустую тренировку' })
  await page.getByRole('tab', { name: 'Дневник' }).tap()
  await expect(rows).toHaveCount(3)
  await expect(page.locator('.np-totals strong').first()).toHaveText('1')
  await first.locator('summary').tap()
  await remove.tap()
  await dialog.getByRole('button', { name: 'Отмена' }).tap()
  await expect(dialog).toHaveCount(0)
  await expect(rows).toHaveCount(3)
  await remove.tap()
  await dialog.getByRole('button', { name: 'Удалить', exact: true }).tap()
  await expect(rows).toHaveCount(2)
  await expect(first).toHaveCount(0)
  await expect(rows.filter({ hasText: 'Тест 2' })).toHaveCount(1)
  const withSets = rows.filter({ hasText: saved.name })
  await withSets.locator('summary').tap()
  await expect(withSets.locator('.np-set')).toHaveCount(saved.sets.length)
  await expect(withSets.getByRole('button', { name: 'Удалить пустую тренировку' })).toHaveCount(0)
  const remaining = await page.evaluate(() => {
    const data: Diary = JSON.parse(localStorage.getItem('nextpin.v1.demo')!).base.diary
    return data.sessions.map((s) => s.id)
  })
  expect(remaining).toEqual([saved.id, 'second'])
})

test('Дневник только с пустыми записями доступен из стартового экрана и очищается до последней', async ({ page }) => {
  await page.evaluate(() => {
    const key = 'nextpin.v1.demo'
    const state = JSON.parse(localStorage.getItem(key)!)
    state.base.diary.sessions = state.base.diary.sessions.filter((s: Diary['sessions'][number]) => !s.sets.length)
    localStorage.setItem(key, JSON.stringify(state))
  })
  await page.reload()
  await page.getByRole('button', { name: 'Показать записи без подходов · 2' }).tap()
  await expect(page.locator('.np-totals strong').first()).toHaveText('0')
  await expect(page.getByRole('button', { name: 'Месяц в PNG' })).toHaveCount(0)
  for (const remaining of [1, 0]) {
    const row = page.locator('.np-log').first()
    await row.locator('summary').tap()
    await row.getByRole('button', { name: 'Удалить пустую тренировку' }).tap()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Удалить', exact: true }).tap()
    await expect(page.locator('.np-log')).toHaveCount(remaining)
  }
  await expect(page.getByText(/Здесь появятся итоги/)).toBeVisible()
  await page.reload()
  await expect(page.locator('h1')).toHaveText('Первая тренировка')
  await expect(page.getByRole('button', { name: /Показать записи без подходов/ })).toHaveCount(0)
})
