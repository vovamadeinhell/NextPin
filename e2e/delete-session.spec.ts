import { expect, test, type Page } from '@playwright/test'
import type { Diary, Session } from '../src/model'
import { emptyDiary } from '../src/state'

test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, timezoneId: 'Europe/Moscow' })

function session(id: string, name: string, day: number, kg: number): Session {
  const startedAt = Date.UTC(2026, 5, day, 12)
  const stationId = 'chest-press'
  const set = { stationId, bodyKg: 80, effort: 'work' as const }
  return {
    id,
    name,
    startedAt,
    endedAt: startedAt + 240_000,
    stationIds: [stationId],
    sets: [
      { ...set, id: id + '-warm', kg: 15, reps: 10, at: startedAt + 60_000, warmup: true },
      { ...set, id: id + '-work', kg, reps: 9, at: startedAt + 120_000 },
    ],
  }
}
const target = session('target', 'Верх тела', 15, 27.5)

async function history(page: Page, sessions: Session[]) {
  await page.clock.setFixedTime(new Date(Date.UTC(2026, 5, 18, 12)))
  await page.addInitScript(
    (diary) => {
      const key = 'nextpin.v1.demo'
      if (!localStorage.getItem(key))
        localStorage.setItem(key, JSON.stringify({ base: { diary, revision: 1 }, pending: [] }))
    },
    { ...emptyDiary(), sessions },
  )
  await page.goto('/')
  await page.getByRole('tab', { name: 'Дневник' }).tap()
}
async function confirm(page: Page) {
  const row = page.locator('.np-log').filter({ hasText: target.name })
  await row.locator('summary').tap()
  const remove = row.getByRole('button', { name: 'Удалить тренировку', exact: true })
  await expect(remove).toBeVisible()
  const button = await remove.boundingBox()
  const firstSet = await row.locator('.np-set').first().boundingBox()
  expect(button!.y + button!.height).toBeLessThanOrEqual(firstSet!.y)
  expect(button!.x).toBeGreaterThanOrEqual(0)
  expect(button!.x + button!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  await remove.tap()
  const dialog = page.getByRole('alertdialog', { name: 'Удалить тренировку?' })
  await expect(dialog).toContainText('Верх тела')
  await expect(dialog).toContainText('15 июн')
  await expect(dialog).toContainText('247,5 кг')
  await expect(dialog).toContainText('без возможности отмены')
  await dialog.getByRole('button', { name: 'Отмена' }).tap()
  await expect(dialog).toHaveCount(0)
  await expect(row.locator('.np-set')).toHaveCount(2)
  await remove.tap()
  await dialog.getByRole('button', { name: 'Удалить', exact: true }).tap()
  await expect(dialog).toHaveCount(0)
  await expect(row).toHaveCount(0)
}

test('Удаление завершённой тренировки сбрасывает фильтр пустого дня и пересчитывает месяц', async ({ page }) => {
  await history(page, [session('other', 'Ноги', 12, 25), target])
  const totals = page.locator('.np-totals strong')
  await expect(totals).toHaveText(['2', '2', '1'])
  const day = page.getByRole('button', { name: /15 июня.*тренировок 1/ })
  await day.tap()
  await expect(day).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.np-log')).toHaveCount(1)
  await confirm(page)
  await expect(day).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Весь месяц' })).toHaveCount(0)
  await expect(page.locator('.np-log')).toContainText('Ноги')
  await expect(totals).toHaveText(['1', '1', '0'])
  await expect(page.locator('.np-total strong')).toHaveText('225')
  await page.reload()
  await expect(page.locator('.finished h2').first()).toContainText('Ноги')
  const remaining = await page.evaluate(() => {
    const diary: Diary = JSON.parse(localStorage.getItem('nextpin.v1.demo')!).base.diary
    return diary.sessions.map((entry) => entry.id)
  })
  expect(remaining).toEqual(['other'])
})

test('Пустой месяц после удаления позволяет перейти к предыдущему', async ({ page }) => {
  await history(page, [session('other', 'Майская тренировка', -5, 25), target])
  await page.getByRole('button', { name: /15 июня.*тренировок 1/ }).tap()
  await confirm(page)
  await expect(page.getByText('В этом месяце тренировок нет.')).toBeVisible()
  await expect(page.locator('.np-totals strong')).toHaveText(['0', '0', '0'])
  await expect(page.getByRole('button', { name: 'Месяц в PNG' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Предыдущий месяц' }).tap()
  await expect(page.locator('.np-log')).toContainText('Майская тренировка')
})

test('После удаления последней тренировки показывается пустой дневник', async ({ page }) => {
  await history(page, [target])
  await confirm(page)
  await expect(page.getByText(/Здесь появятся итоги первой завершённой тренировки/)).toBeVisible()
  await page.reload()
  await expect(page.locator('h1')).toHaveText('Первая тренировка')
})
