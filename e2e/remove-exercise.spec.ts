import { expect, test, type Locator, type Page } from '@playwright/test'
import { emptyDiary } from '../src/state'

test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true })

const chest = 'Жим от груди сидя'
const plate = 'Рычажный жим от груди'
const dumbbells = 'Жим гантелей на скамье'
const remove = 'Убрать из плана'
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog', { name: remove, exact: true })
const plan = (page: Page) => page.locator('#exercise-plan')
const gym = (page: Page) => page.getByRole('tab', { name: 'Зал', exact: true })

async function openWorkout(page: Page, scenario: 'empty' | 'warmup' | 'single') {
  const diary = emptyDiary()
  const startedAt = Date.now() - 600_000
  diary.sessions.push({
    id: 'today',
    name: 'Верх тела',
    startedAt,
    stationIds: scenario === 'single' ? ['chest-press'] : ['chest-press', 'plate-press', 'db-press'],
    sets:
      scenario === 'warmup'
        ? [
            {
              id: 'warm',
              stationId: 'chest-press',
              kg: 20,
              reps: 8,
              effort: 'work',
              warmup: true,
              bodyKg: 0,
              at: startedAt + 30_000,
            },
          ]
        : [],
  })
  await page.addInitScript((diary) => {
    const key = 'nextpin.v1.demo'
    if (!localStorage.getItem(key))
      localStorage.setItem(key, JSON.stringify({ base: { revision: 1, diary }, pending: [] }))
  }, diary)
  await page.goto('/')
  await expect(page.locator('h1')).toHaveText(chest)
}

async function confirm(page: Page, name: string, action: 'Убрать' | 'Отмена') {
  const modal = dialog(page)
  await expect(modal).toContainText(name)
  await expect(button(modal, action)).toBeInViewport({ ratio: 0.98 })
  await button(modal, action).tap()
  await expect(modal).toBeHidden()
}

test('Быстрый план · отмена сохраняет черновик, удаление переключает упражнение и сбрасывает черновик', async ({
  page,
}) => {
  await openWorkout(page, 'empty')
  const weight = page.getByRole('combobox', { name: 'Вес', exact: true })
  await expect(weight).toHaveAttribute('data-value', '40')
  await button(page, '+5 кг').tap()
  await expect(weight).toHaveAttribute('data-value', '45')
  const chooseCurrent = async () => {
    await page.locator('.plan-jump').tap()
    await button(page.locator('.plan-menu'), remove).tap()
    await button(dialog(page), chest).tap()
  }
  await chooseCurrent()
  await confirm(page, chest, 'Отмена')
  await expect(page.locator('h1')).toHaveText(chest)
  await expect(weight).toHaveAttribute('data-value', '45')
  await expect(plan(page).locator('.plan-line')).toHaveCount(3)
  await chooseCurrent()
  await confirm(page, chest, 'Убрать')
  await expect(page.locator('h1')).toHaveText(new RegExp(plate + '|' + dumbbells))
  await expect(plan(page).locator('.plan-line')).toHaveCount(2)
  await expect(plan(page)).not.toContainText(chest)
  // Re-add before reloading so a stale in-memory draft cannot go unnoticed.
  await gym(page).tap()
  await page.locator('#station-chest-press').tap()
  await expect(page.locator('h1')).toHaveText(chest)
  await expect(weight).toHaveAttribute('data-value', '40')
  await expect(plan(page).locator('.plan-line')).toHaveCount(3)
})

test('Полный план и зал · разминку нельзя убрать, снятые упражнения не возвращаются после перезагрузки', async ({
  page,
}) => {
  await openWorkout(page, 'warmup')
  await button(plan(page), remove).tap()
  const modal = dialog(page)
  await expect(button(modal, plate)).toBeVisible()
  await expect(button(modal, chest)).toHaveCount(0)
  await button(modal, dumbbells).tap()
  await confirm(page, dumbbells, 'Убрать')
  await expect(plan(page).locator('.plan-line')).toHaveCount(2)
  await expect(plan(page)).not.toContainText(dumbbells)
  await gym(page).tap()
  const row = (id: string) => page.locator('.equipment-row').filter({ has: page.locator('#station-' + id) })
  await expect(row('chest-press')).toContainText('В плане')
  await expect(button(row('chest-press'), remove)).toHaveCount(0)
  await expect(button(row('db-press'), remove)).toHaveCount(0)
  const removePlate = button(row('plate-press'), remove)
  await removePlate.tap()
  await confirm(page, plate, 'Отмена')
  await expect(row('plate-press')).toContainText('В плане')
  await removePlate.tap()
  await confirm(page, plate, 'Убрать')
  await page.reload()
  await expect(page.locator('h1')).toHaveText(chest)
  await expect(plan(page).locator('.plan-line')).toHaveCount(1)
  await expect(page.locator('.history-line')).toContainText('Разминка')
  await expect(button(plan(page), remove)).toHaveCount(0)
})

test('Последнее упражнение · пустую тренировку можно только отменить целиком', async ({ page }) => {
  await openWorkout(page, 'single')
  await expect(button(plan(page), remove)).toHaveCount(0)
  await button(plan(page), 'Отменить тренировку').tap()
  await button(page.getByRole('alertdialog'), 'Убрать').tap()
  await expect(page.locator('h1')).toHaveText('Первая тренировка')
})
