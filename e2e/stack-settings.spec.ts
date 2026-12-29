import { expect, test, type Page } from '@playwright/test'
import { emptyDiary } from '../src/state'

test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true })

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: 'Шкала веса', exact: true })
const picker = (page: Page) => panel(page).getByRole('combobox', { name: 'Профиль шкалы' })

async function gym(page: Page) {
  await expect(page.locator('h1')).toHaveText('Первая тренировка')
  await page.getByRole('tab', { name: 'Зал', exact: true }).tap()
  await expect(page.locator('h1')).toHaveText('Мой зал')
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript((diary) => {
    const key = 'nextpin.v1.demo'
    if (!localStorage.getItem(key))
      localStorage.setItem(key, JSON.stringify({ base: { revision: 1, diary }, pending: [] }))
  }, emptyDiary())
  await page.goto('/')
  await gym(page)
})

async function choose(page: Page, name: string) {
  await picker(page).tap()
  const list = page.getByRole('listbox', { name: 'Профиль шкалы' })
  await list.getByRole('option', { name, exact: true }).tap()
  await expect(list).toBeHidden()
  await expect(picker(page)).toHaveText(name)
}

async function close(page: Page, action: 'Сохранить' | 'Отмена') {
  await panel(page).getByRole('button', { name: action }).tap()
  await expect(panel(page)).toBeHidden()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
}

test('Зал · свои отметки, проверка порядка, отмена и сохранение после перезагрузки', async ({ page }) => {
  const scale = button(page, 'Шкала веса · Жим от груди сидя')
  const marks = panel(page).getByLabel('Отметки, кг')
  const save = panel(page).getByRole('button', { name: 'Сохранить' })
  await button(page, 'Настроить зал').tap()
  await expect(button(page, 'Шкала веса · Рычажный жим от груди')).toHaveCount(0)
  await expect(button(page, 'Шкала веса · Брусья с противовесом')).toHaveCount(1)
  await expect(button(page, 'Шкала веса · Сведение рук в двойном кроссовере')).toHaveCount(1)
  await scale.tap()
  await expect(picker(page)).toHaveText('Стандартная')
  await choose(page, 'По отметкам')
  await expect(panel(page)).toBeInViewport({ ratio: 0.99 })
  for (const value of ['5', '0 5', '5 5', '10 5', '5 9,123', '5 1501']) {
    await marks.fill(value)
    await expect(save).toBeDisabled()
    await expect(panel(page).getByRole('status')).toBeVisible()
  }
  await marks.fill('4,5 9\n13.25 18')
  await expect(save).toBeEnabled()
  await close(page, 'Сохранить')
  await expect(page.locator('#station-chest-press')).toContainText('Своя шкала')
  await scale.tap()
  await marks.fill('1 2 3')
  await close(page, 'Отмена')
  await page.reload()
  await gym(page)
  await button(page, 'Настроить зал').tap()
  await scale.tap()
  await expect(picker(page)).toHaveText('По отметкам')
  await expect(marks).toHaveValue('4.5 9 13.25 18')
})

test('Зал · свой шаг, микровес и возврат исходной шкалы пользовательского тренажёра', async ({ page }) => {
  await button(page, 'Свой тренажёр').tap()
  await page.getByLabel('Название', { exact: true }).fill('Жим у окна')
  await page.getByLabel('Микровес, кг').fill('0')
  await button(page, 'Создать').tap()
  await button(page, 'Настроить зал').tap()
  const scale = button(page, 'Шкала веса · Жим у окна')
  const field = (name: string) => panel(page).getByLabel(name + ', кг', { exact: true })
  const save = panel(page).getByRole('button', { name: 'Сохранить' })
  await scale.tap()
  await expect(panel(page)).toContainText('без микровеса')
  await choose(page, 'Свой шаг')
  await field('Первая плита').fill('1,25')
  await field('Шаг').fill('3.75')
  await field('Максимум').fill('16')
  await expect(save).toBeDisabled()
  await expect(panel(page).getByRole('status')).toContainText('целое число шагов')
  await field('Максимум').fill('16,25')
  await field('Микровес').fill('3,75')
  await expect(save).toBeDisabled()
  await expect(panel(page).getByRole('status')).toContainText('меньше шага')
  await field('Микровес').fill('0,5')
  await expect(panel(page)).toBeInViewport({ ratio: 0.99 })
  await close(page, 'Сохранить')
  await expect(scale).toHaveAttribute('aria-description', 'Шаг 3,75 кг')
  await expect(page.locator('#station-chest-press')).not.toContainText('Шаг 3,75 кг')
  await page.reload()
  await gym(page)
  await button(page, 'Настроить зал').tap()
  await scale.tap()
  await expect(picker(page)).toHaveText('Свой шаг')
  await expect(field('Первая плита')).toHaveValue('1.25')
  await expect(field('Шаг')).toHaveValue('3.75')
  await expect(field('Максимум')).toHaveValue('16.25')
  await expect(field('Микровес')).toHaveValue('0.5')
  await choose(page, 'Стандартная')
  await expect(panel(page)).toContainText('без микровеса')
  await close(page, 'Сохранить')
  await scale.tap()
  await expect(picker(page)).toHaveText('Стандартная')
  await expect(panel(page)).toContainText('Шаг 5 кг')
  await expect(panel(page)).toContainText('без микровеса')
})

test('Свой тренажёр · дробный шаг при создании и быстрые кнопки', async ({ page }) => {
  await button(page, 'Свой тренажёр').tap()
  await page.getByLabel('Название', { exact: true }).fill('Жим в углу')
  await page.getByLabel('Шаг, кг', { exact: true }).fill('4,6')
  await page.getByLabel('Микровес, кг').fill('1.15')
  await button(page, 'Создать').tap()
  await button(page, 'Настроить зал').tap()
  await button(page, 'Шкала веса · Жим в углу').tap()
  await expect(panel(page)).toContainText('Шаг 4,6 кг · микровес +1,15 кг')
  await close(page, 'Отмена')
})
