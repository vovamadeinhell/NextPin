import { expect, test, type Page } from '@playwright/test'
import { emptyDiary } from '../src/state'
import type { Diary } from '../src/model'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const input = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true })
const diary = (page: Page): Promise<Diary> =>
  page.evaluate(() => JSON.parse(localStorage.getItem('nextpin.v1.demo')!).base.diary)
async function select(page: Page, field: string, value: string, query?: string) {
  await input(page, field).click()
  const panel = page.locator('.picker-panel:visible')
  await expect(panel).toBeInViewport({ ratio: 0.99 })
  if (query) await panel.getByRole('searchbox').fill(query)
  await panel.getByRole('option', { name: value, exact: true }).click()
  await expect(panel).toBeHidden()
}
async function checkWidth(page: Page) {
  const actual = await page.locator('.app-scroll').evaluate((el) => {
    el.scrollLeft = 100
    return [el.scrollWidth - el.clientWidth, el.scrollLeft, document.documentElement.scrollWidth - innerWidth]
  })
  expect(actual).toEqual([0, 0, 0])
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript((diary) => {
    const key = 'nextpin.v1.demo'
    if (!localStorage.getItem(key))
      localStorage.setItem(key, JSON.stringify({ base: { revision: 1, diary }, pending: [] }))
  }, emptyDiary())
  await page.goto('/')
})

test('Личная программа · редактирование, запуск, цели, повтор и удаление без потери истории', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const tap = (name: string) => button(page, name).click()
  const program = 'Понедельник · Спина'
  await tap('Мои программы')
  await tap('Создать программу')
  const save = button(page, 'Сохранить программу')
  await expect(save).toBeDisabled()
  await page.getByLabel('Название программы').fill(program)
  await expect(save).toBeDisabled()
  await select(page, 'Добавить упражнение', 'Тяга верхнего блока', 'верхний блок')
  await select(page, 'Подходы', '4')
  await select(page, 'Повторы от', '4')
  await select(page, 'Повторы до', '6')
  await select(page, 'Отдых', '150 с')
  await select(page, 'Добавить упражнение', 'Жим от груди сидя', 'жим')
  await page.locator('.program-grip').first().press('ArrowDown')
  await expect(page.locator('.program-entry')).toContainText(['Жим от груди сидя', '4 × 4–6'])
  await tap('Ниже')
  await save.click()
  const saved = (await diary(page)).programs![0]
  expect(saved.exercises[0]).toEqual({ stationId: 'pulldown', sets: 4, minReps: 4, maxReps: 6, rest: 150 })
  await page.reload()
  await page.getByRole('tab', { name: 'Зал' }).click()
  await input(page, 'Поиск по залу').fill('Понедельник')
  await page.getByRole('option', { name: /Понедельник/ }).click()
  await tap('Изменить')
  await page.getByLabel('Название программы').fill(program + ' и грудь')
  await page.locator('.program-grip').first().dragTo(page.locator('.program-grip').last())
  await expect(page.locator('.program-entry')).toContainText(['Жим от груди сидя', 'Тяга верхнего блока'])
  await page.locator('.program-entry').last().click()
  await tap('Выше')
  await save.click()
  const list = (await diary(page)).programs!
  expect(list).toEqual([{ ...saved, name: program + ' и грудь' }])
  await tap('Начать тренировку')
  await expect(page.locator('h1')).toHaveText('Тяга верхнего блока')
  await expect(input(page, 'Повторы')).toHaveAttribute('data-value', '5')
  await expect(page.locator('.set-title')).toContainText('Подход 1 из 4')
  await tap('Записать подход')
  await expect(page.getByRole('timer')).toHaveText(/^2:[12]\d|^2:30$/)
  await expect(page.locator('.plan-count')).toHaveText(['1/4', '0/3'])
  await page.getByRole('slider').press('End')
  await expect(page.locator('h1')).toHaveText('Тренировка завершена')
  const before = (await diary(page)).sessions[0]
  await tap('Мои программы')
  await page.locator('.program-name').click()
  await tap('Удалить')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Удалить', exact: true }).click()
  await expect(page.locator('.program-name')).toHaveCount(0)
  await page.getByRole('tab', { name: 'Тренировка', exact: true }).click()
  await tap('Повторить прошлую тренировку')
  await expect(page.locator('.set-title')).toContainText('Подход 1 из 4')
  const after = await diary(page)
  expect(after.programs).toHaveLength(0)
  expect(after.sessions).toHaveLength(2)
  expect(after.sessions[0]).toEqual(before)
  expect(after.sessions[1]).toMatchObject({
    name: before.name,
    goals: before.goals,
    stationIds: before.stationIds,
    sets: [],
  })
  expect(after.sessions[1].id).not.toEqual(before.id)
  expect(after.sessions[1].endedAt).toBeUndefined()
  expect(errors).toEqual([])
})

test.describe('Сенсорный редактор', () => {
  test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
  test('Сохранение одним касанием, без срабатывания при отмене и прокрутке', async ({ page, browserName }) => {
    await button(page, 'Мои программы').tap()
    await button(page, 'Создать программу').tap()
    await page.getByLabel('Название программы').fill('Тест касания')
    await select(page, 'Добавить упражнение', 'Жим от груди сидя', 'жим')
    const save = button(page, 'Сохранить программу')
    if (browserName === 'chromium') {
      const client = await page.context().newCDPSession(page)
      await save.scrollIntoViewIfNeeded()
      const box = await save.boundingBox()
      if (!box) throw Error('Кнопка сохранения недоступна')
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
      await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, y: point.y - 60 }] })
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      expect((await diary(page)).programs ?? []).toEqual([])
    }
    await save.tap()
    await expect(page.locator('.program-preview li')).toHaveCount(1)
    expect((await diary(page)).programs).toHaveLength(1)
    expect((await diary(page)).sessions).toHaveLength(0)
  })

  for (const suppressClick of [false, true])
    test(
      'Перетаскивание через открытую строку, отмена жеста и правки во время тренировки' +
        (suppressClick ? ' · без события click' : ''),
      async ({ page, browserName }) => {
        test.skip(browserName !== 'chromium', 'Сенсорный ввод через CDP')
        await page.getByRole('tab', { name: 'Зал' }).tap()
        await button(page, 'Мои программы').tap()
        await button(page, 'Создать программу').tap()
        await page.getByLabel('Название программы').fill('Верх')
        await select(page, 'Добавить упражнение', 'Тяга верхнего блока', 'верхний блок')
        await select(page, 'Добавить упражнение', 'Жим от груди сидя', 'жим')
        await checkWidth(page)
        const grips = page.locator('.program-grip')
        await page.locator('.program-order').evaluate((el) => el.scrollIntoView({ block: 'center' }))
        const client = await page.context().newCDPSession(page)
        const swipe = async (end: 'touchCancel' | 'touchEnd') => {
          const a = await grips.first().boundingBox()
          const b = await grips.last().boundingBox()
          if (!a || !b) throw Error('Не найдены ручки сортировки')
          for (let step = 0; step <= 8; step++) {
            await client.send('Input.dispatchTouchEvent', {
              type: step ? 'touchMove' : 'touchStart',
              touchPoints: [
                {
                  x: a.x + a.width / 2,
                  y: a.y + a.height / 2 + ((b.y + b.height / 2 - a.y - a.height / 2) * step) / 8,
                },
              ],
            })
          }
          await client.send('Input.dispatchTouchEvent', { type: end, touchPoints: [] })
        }
        await swipe('touchCancel')
        await expect(page.locator('.program-entry').first()).toContainText('Тяга верхнего блока')
        const save = button(page, 'Сохранить программу')
        // A WebView can deliver the entire touch sequence after sorting but
        // suppress its compatibility mouse events. Keep the real one-tap path.
        if (suppressClick)
          await save.evaluate((el) =>
            el.addEventListener('touchstart', (e) => e.preventDefault(), { once: true, passive: false }),
          )
        await swipe('touchEnd')
        await save.tap()
        await expect(page.locator('.program-preview li')).toContainText(['Жим от груди сидя', 'Тяга верхнего блока'])
        expect((await diary(page)).programs).toHaveLength(1)
        await checkWidth(page)
        await button(page, 'Начать тренировку').tap()
        await expect(page.locator('h1')).toHaveText('Жим от груди сидя')
        const running = (await diary(page)).sessions[0]
        await page.getByRole('tab', { name: 'Зал' }).tap()
        await button(page, 'Мои программы').tap()
        await page.locator('.program-name').tap()
        await expect(button(page, 'Начать тренировку')).toHaveCount(0)
        await button(page, 'Изменить').tap()
        await page.locator('.program-entry').first().tap()
        await button(page, 'Убрать Жим от груди сидя').tap()
        await button(page, 'Сохранить программу').tap()
        await expect(page.locator('.program-preview li')).toHaveCount(1)
        expect((await diary(page)).sessions).toEqual([running])
      },
    )
})
