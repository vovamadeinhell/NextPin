import { test, expect } from '@playwright/test'
import { emptyDiary } from '../src/state'

for (const [width, height] of [
  [390, 844],
  [1200, 800],
]) {
  test(`Дискомфорт · остановка, замена и исправление отметки при ширине ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.addInitScript((diary) => {
      const key = 'nextpin.v1.demo'
      if (!localStorage.getItem(key))
        localStorage.setItem(key, JSON.stringify({ base: { revision: 1, diary }, pending: [] }))
    }, emptyDiary())
    await page.goto('/')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const record = button('Записать подход')
    const weight = page.getByRole('combobox', { name: 'Вес', exact: true })
    const stop = page.getByRole('heading', { name: 'Смените упражнение' })
    const assertStopped = async () => {
      await expect(stop).toBeVisible()
      await expect(page.locator('.exercise-stop')).toContainText('50 кг × 10')
      await expect(page.getByRole('heading', { name: /Подход [0-9]/ })).toHaveCount(0)
      await expect(record).toHaveCount(0)
      await expect(weight).toHaveCount(0)
      await expect(page.locator('.advice, .efforts')).toHaveCount(0)
      await expect(button('Таймер отдыха')).toHaveCount(0)
      await expect(page.locator('.history-line')).toHaveCount(1)
      await expect(page.locator('.finish-slide')).toBeVisible()
      await expect(button('Выбрать в зале')).toBeVisible()
      await expect(button('Подобрать замену')).toBeVisible()
    }
    await page.getByRole('tab', { name: 'Зал' }).click()
    await page.getByRole('combobox', { name: 'Поиск по залу' }).fill('тяга')
    await page.getByRole('option', { name: /Тяга верхнего блока(?! узким| обратным)/ }).click()
    await button('Начать').click()
    await button('+5 кг').click()
    await expect(weight).toHaveAttribute('data-value', '50')
    await page.locator('.efforts').getByText('Дискомфорт').click()
    await record.click()
    await assertStopped()
    await expect(stop).toBeInViewport()
    await expect(button('Подобрать замену')).toBeInViewport({ ratio: 1 })
    await expect(button('Выбрать в зале')).toBeInViewport({ ratio: 1 })
    await page.reload()
    await assertStopped()
    await button('Подобрать замену').click()
    const menu = page.getByRole('dialog', { name: 'Подобрать замену' })
    await menu.getByRole('button', { name: /Рычажная вертикальная тяга/ }).click()
    await menu.getByRole('button', { name: 'Заменить' }).click()
    await expect(page.locator('h1')).toHaveText('Рычажная вертикальная тяга')
    await expect(record).toBeEnabled()
    await button('Отменить').click()
    await assertStopped()
    await expect(button('Отменить')).toHaveCount(0)
    await button('Удалить подход 1').click()
    await expect(stop).toHaveCount(0)
    await expect(record).toBeEnabled()
    await expect(weight).toHaveAttribute('data-value', '45')
    await expect(page.getByRole('combobox', { name: 'Повторы' })).toHaveAttribute('data-value', '10')
    await button('Отменить').click()
    await assertStopped()
  })
}
