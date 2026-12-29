import { expect, test, type Page } from '@playwright/test'
import { emptyDiary } from '../src/state'

test.use({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true })

async function openWorkout(page: Page, previousPain = false) {
  const diary = emptyDiary()
  const now = Date.now()
  if (previousPain) {
    diary.sessions.push({
      id: 'previous',
      name: 'Спина',
      stationIds: ['pulldown'],
      startedAt: now - 90000000,
      endedAt: now - 86400000,
      sets: [
        { id: 'prior-pain', stationId: 'pulldown', at: now - 86500000, effort: 'pain', kg: 50, reps: 10, bodyKg: 0 },
      ],
    })
  }
  diary.sessions.push({
    id: 'current',
    name: 'Верх тела',
    stationIds: ['pulldown', 'chest-press'],
    startedAt: now - 60000,
    sets: [],
  })
  await page.addInitScript((diary) => {
    const key = 'nextpin.v1.demo'
    if (!localStorage.getItem(key))
      localStorage.setItem(key, JSON.stringify({ base: { revision: 1, diary }, pending: [] }))
  }, diary)
  await page.goto('/')
  await expect(page.locator('h1')).toHaveText('Тяга верхнего блока')
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const effort = (page: Page, name: string) => page.getByRole('radio', { name, exact: true })

test('Рабочее усилие на разминке после прошлого дискомфорта оставляет подсказку в контексте прошлой тренировки', async ({
  page,
}) => {
  await openWorkout(page, true)
  const weight = page.getByRole('combobox', { name: 'Вес', exact: true })
  await expect(weight).toHaveAttribute('data-value', '45')
  await button(page, 'Разминка').tap()
  await button(page, '−5 кг').tap()
  await button(page, '−5 кг').tap()
  await expect(effort(page, 'Рабочий')).toBeChecked()
  await button(page, 'Записать разминку').tap()
  await expect(page.locator('.history-line')).toContainText('Разминка · Усилие · Рабочий')
  await expect(page.locator('.history-line')).toContainText('35 кг')
  await expect(page.locator('.exercise-stop, .exercise .warning')).toHaveCount(0)
  await expect(page.locator('.advice')).toContainText('В прошлой тренировке был дискомфорт')
  await expect(page.locator('.advice')).not.toContainText('Прервите упражнение')
  await expect(page.getByRole('timer')).toBeVisible()
  await expect(weight).toHaveAttribute('data-value', '45')
  await button(page, 'Записать подход').tap()
  await expect(page.locator('.history-line')).toHaveCount(2)
  await expect(page.locator('.advice')).not.toContainText(/дискомфорт|Прервите упражнение/i)
})

test('Реальный дискомфорт на разминке блокирует только свою станцию и сохраняется при смене упражнения', async ({
  page,
}) => {
  await openWorkout(page)
  await button(page, 'Разминка').tap()
  await effort(page, 'Дискомфорт').tap()
  await expect(page.locator('.exercise .warning')).toContainText('Прервите упражнение')
  await button(page, 'Записать разминку').tap()
  await expect(page.locator('.exercise-stop')).toContainText('До конца тренировки')
  await expect(page.getByRole('timer')).toHaveCount(0)
  await page.locator('.plan-jump').tap()
  await page.getByRole('option', { name: /Жим от груди сидя/ }).tap()
  await expect(effort(page, 'Рабочий')).toBeChecked()
  await button(page, 'Разминка').tap()
  await effort(page, 'Дискомфорт').tap()
  await expect(page.locator('.exercise .warning')).toBeVisible()
  await effort(page, 'Рабочий').tap()
  await expect(page.locator('.exercise .warning')).toHaveCount(0)
  await button(page, 'Записать разминку').tap()
  await expect(page.locator('.history-line').first()).toContainText('Разминка · Усилие · Рабочий')
  await expect(page.locator('.advice')).toBeVisible()
  await expect(page.locator('.advice')).not.toContainText(/дискомфорт|Прервите упражнение/i)
  await page.locator('.plan-jump').tap()
  await page.getByRole('option', { name: /Тяга верхнего блока · Дискомфорт/ }).tap()
  await expect(page.locator('.exercise-stop')).toContainText('До конца тренировки')
  await expect(button(page, 'Записать подход')).toHaveCount(0)
})
