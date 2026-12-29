import { test, expect, webkit } from '@playwright/test'
import { existsSync } from 'node:fs'
import { seed } from '../src/domain/seed'

test.skip(!existsSync(webkit.executablePath()), 'Для проверки нужен npx playwright install webkit')
test.use({
  browserName: 'webkit',
  launchOptions: { args: [] },
  viewport: { width: 430, height: 760 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
})

test('Посадка · лёгкая панель для жима и отсутствие кнопки у ягодичного моста', async ({ page }) => {
  const diary = seed()
  diary.setups['chest-press'] = { seat: 4, back: 2, pad: 7 }
  diary.setups.bridge = { seat: 3 }
  await page.addInitScript((diary) => {
    localStorage.setItem('nextpin.v1.demo', JSON.stringify({ base: { revision: 1, diary }, pending: [] }))
  }, diary)
  await page.goto('/')
  const trigger = page.getByRole('button', { name: /Настроить посадку/ })
  const panel = page.getByRole('dialog', { name: 'Настройка посадки' })
  const seat = panel.getByRole('combobox', { name: 'Сиденье' })
  await expect(trigger).not.toContainText('Валик')
  const exercise = page.locator('.exercise-body')
  const before = await exercise.boundingBox()
  await trigger.tap()
  await expect(panel).toBeInViewport({ ratio: 1 })
  await expect.poll(() => exercise.boundingBox()).toEqual(before)
  await expect(panel.getByRole('combobox')).toHaveCount(2)
  await expect(panel.getByRole('combobox', { name: 'Спинка' })).toHaveAttribute('data-value', '2')
  await expect(page.locator('.setup-panel > canvas')).toHaveCount(0)
  await seat.tap()
  await expect(seat).toHaveAttribute('aria-expanded', 'true')
  const picker = page.locator('.picker-panel:visible')
  await expect(picker).toBeInViewport({ ratio: 1 })
  await expect(picker.locator('canvas')).toHaveCount(0)
  await seat.tap()
  await expect(picker).toBeHidden()
  await expect(panel).toBeVisible()
  await seat.tap()
  await picker.getByRole('option', { name: '9', exact: true }).tap()
  await expect(seat).toHaveAttribute('data-value', '9')
  await expect(picker).toBeHidden()
  await panel.getByRole('button', { name: 'Отмена' }).tap()
  await expect(panel).toBeHidden()
  await trigger.tap()
  await expect(seat).toHaveAttribute('data-value', '4')
  await seat.tap()
  await picker.getByRole('option', { name: '5', exact: true }).tap()
  await expect(seat).toHaveAttribute('aria-expanded', 'false')
  await panel.getByRole('button', { name: 'Сохранить' }).tap()
  await expect(panel).toBeHidden()
  await expect(trigger).toContainText('Сиденье 5 · Спинка 2')
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('nextpin.v1.demo')!).base.diary.setups)
  expect(saved['chest-press']).toEqual({ seat: 5, back: 2, pad: 7 })

  await page.getByRole('tab', { name: 'Зал' }).tap()
  await page.getByRole('combobox', { name: 'Поиск по залу' }).fill('ягодичный мост')
  await page.getByRole('option', { name: /Ягодичный мост на дисках/ }).tap()
  await expect(page.locator('h1')).toHaveText('Ягодичный мост на дисках')
  await expect(page.locator('.setup')).toHaveCount(0)
  await expect(trigger).toHaveCount(0)
})

test('Эффекты кнопок, ползунка и поиска не расширяют область прокрутки', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  async function checkWidth() {
    await page.evaluate(() => document.fonts.ready)
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const widths = await page.locator('.app-scroll').evaluate((el) => {
      el.scrollLeft = 500
      return [document.documentElement.scrollWidth, el.clientWidth, el.scrollWidth, el.scrollLeft]
    })
    expect(widths).toEqual([430, 430, 430, 0])
  }
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Записать подход' })).toBeVisible()
  await checkWidth()
  await page.locator('.finish-slide').scrollIntoViewIfNeeded()
  await checkWidth()
  await page.getByRole('tab', { name: 'Зал' }).tap()
  await expect(page.getByRole('combobox', { name: 'Поиск по залу' })).toBeVisible()
  await checkWidth()
  for (const [tab, heading] of [
    ['Мышцы', 'Карта мышц'],
    ['Дневник', 'Дневник'],
  ]) {
    await page.getByRole('tab', { name: tab }).tap()
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible()
    await checkWidth()
  }
  await page.getByRole('button', { name: 'Настройки', exact: true }).tap()
  await expect(page.getByRole('heading', { name: 'Настройки', exact: true })).toBeVisible()
  await checkWidth()
  expect(errors).toEqual([])
})

test('Меню веса выезжает от кнопки и сохраняет выбранную строку при повороте', async ({ page }) => {
  await page.goto('/')
  const trigger = page.getByRole('combobox', { name: 'Вес', exact: true })
  const menu = page.locator('.picker-panel')
  const selected = menu.getByRole('option', { selected: true })
  await trigger.tap()
  await expect(menu).toHaveCSS('animation-name', 'dropdown-slide')
  await expect(menu).toHaveAttribute('data-side', 'bottom')
  await expect(selected).toBeInViewport({ ratio: 0.99 })
  await expect
    .poll(async () => {
      const bounds = (await trigger.boundingBox())!
      return Math.abs((await menu.boundingBox())!.y - bounds.y - bounds.height - 6)
    })
    .toBeLessThan(1)
  await page.setViewportSize({ width: 667, height: 320 })
  await expect(selected).toBeInViewport({ ratio: 0.99 })
  await expect(menu).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await trigger.tap()
  await expect(menu).toHaveAttribute('data-side', 'top')
  await expect(menu).toHaveCSS('animation-name', 'none')
  await expect(selected).toBeInViewport({ ratio: 0.99 })
  await trigger.tap()
  await expect(menu).toBeHidden()
})

test('Правка подхода с вложенным списком и отменой при касании', async ({ page }) => {
  await page.goto('/')
  const pencil = page.getByRole('button', { name: 'Изменить подход 2' })
  const editor = page.getByRole('dialog', { name: 'Изменить подход' })
  await pencil.tap()
  await expect(editor).toBeInViewport({ ratio: 0.99 })
  const field = editor.getByRole('combobox', { name: 'Тип подхода' })
  await field.tap()
  await page.getByRole('option', { name: 'Разминка', exact: true }).tap()
  await expect(field).toHaveAttribute('data-value', 'warmup')
  await editor.getByRole('button', { name: 'Отмена' }).tap()
  await expect(editor).toBeHidden()
  await pencil.tap()
  await expect(field).toHaveAttribute('data-value', 'work')
  await editor.getByRole('combobox', { name: 'Повторы' }).tap()
  await page.getByRole('option', { name: '9', exact: true }).tap()
  await editor.getByRole('button', { name: 'Сохранить' }).tap()
  await expect(editor).toBeHidden()
  await expect(page.locator('.history-line').first()).toContainText('60 кг × 9')
  await expect(page.getByRole('timer')).toHaveCount(0)
})

test('Вес на iPhone · ввод вне списка, возврат к тому же числу и поворот', async ({ page }) => {
  await page.goto('/')
  const picker = page.getByRole('combobox', { name: 'Вес', exact: true })
  await picker.tap()
  const input = page.getByRole('textbox', { name: 'Вес вручную, кг' })
  await input.tap()
  await input.fill('47,65')
  await page.setViewportSize({ width: 430, height: 395 })
  await expect(input).toBeInViewport({ ratio: 0.99 })
  await page.getByRole('button', { name: 'Применить вес' }).tap()
  await expect(picker).toHaveAttribute('data-value', '47.65')
  await page.setViewportSize({ width: 667, height: 320 })
  await picker.tap()
  const current = page.getByRole('option', { selected: true })
  await expect(current).toContainText('47,65 кг · вручную')
  await expect(current).toBeInViewport({ ratio: 0.99 })
  await page.getByRole('option', { name: '50 кг', exact: true }).tap()
  await expect(picker).toHaveAttribute('data-value', '50')
})
