import { test, expect, type Page } from '@playwright/test'
import { pathToFileURL } from 'node:url'
import { seed } from '../src/domain/seed'
import { emptyDiary } from '../src/state'

const errors = new WeakMap<Page, string[]>()
test.beforeEach(async ({ page }) => {
  const list: string[] = []
  errors.set(page, list)
  page.on('pageerror', (error) => list.push(error.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') list.push(msg.text())
  })
})
test.afterEach(async ({ page }) => {
  expect(errors.get(page)).toEqual([])
})
async function bounds(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
  const viewport = page.locator('.app-scroll')
  expect(await viewport.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  await viewport.evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await expect
    .poll(() =>
      page.evaluate(() => {
        const dock = document.querySelector('.dock')!.getBoundingClientRect()
        return Math.round(document.querySelector('main')!.getBoundingClientRect().bottom - dock.top)
      }),
    )
    .toBeLessThanOrEqual(0)
}

async function pick(page: Page, label: string, value: string, name = value) {
  const trigger = page.getByRole('combobox', { name: label, exact: true })
  await trigger.click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  const panel = page.locator('.picker-panel:visible')
  await expect(panel).toBeInViewport({ ratio: 0.99 })
  const list = panel.getByRole('listbox')
  await list.getByRole('option', { name, exact: true }).click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await expect(trigger).toHaveAttribute('data-value', value)
  await expect(panel).toBeHidden()
}

const viewports = [
  [360, 800],
  [320, 640],
  [1366, 900],
  [390, 844],
] as const
for (const [width, height] of viewports) {
  test('Тренировка ' + width + ' × ' + height + (width === 390 ? ' · reduced motion' : ''), async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ reducedMotion: width === 390 ? 'reduce' : 'no-preference' })
    await page.goto('/')
    const record = page.getByRole('button', { name: 'Записать подход' })
    await expect(record).toBeVisible()
    await bounds(page)
    await page.locator('.app-scroll').evaluate((el) => el.scrollTo(0, 0))
    const micro = page.getByRole('switch', { name: /Микровес/ })
    await micro.click()
    const kg = page.getByRole('combobox', { name: 'Вес', exact: true })
    await expect(kg).toHaveAttribute('data-value', '62.5')
    await micro.click()
    const step = page.getByRole('button', { name: '+2.5 кг', exact: true })
    await step.click({ clickCount: 10, delay: 10 })
    await expect(kg).toHaveAttribute('data-value', '85')
    await pick(page, 'Вес', '60', '60 кг')
    await page.getByText('Запас 2+', { exact: true }).first().click()
    await record.click()
    await expect(page.getByRole('heading', { name: 'Подход 4' })).toBeVisible()
    const timer = page.getByRole('button', { name: 'Таймер отдыха' })
    await expect(timer).toBeVisible()
    await checkDock(page)
    const before = await timer.boundingBox()
    await timer.click()
    await checkDock(page)
    await page.getByRole('button', { name: '+30 с' }).click()
    expect((await timer.boundingBox())?.y).toBeCloseTo(before!.y, 0)
    await expect(page.getByRole('timer')).toContainText(/[12]:/)
    await page.getByRole('button', { name: 'Пропустить' }).click()
    await expect(timer).toHaveCount(0)
    await page.getByRole('button', { name: 'Тренажёр занят' }).click()
    const swap = page.getByRole('dialog', { name: 'Тренажёр занят' })
    await expect(swap).toBeInViewport({ ratio: 0.99 })
    await swap.getByRole('button', { name: /Рычажный жим от груди/ }).click()
    await swap.getByRole('button', { name: 'Заменить' }).click()
    await expect(page.locator('h1')).toHaveText('Рычажный жим от груди')
    await expect(page.getByText(/На сторону/)).toBeVisible()
    await bounds(page)
    await page.getByRole('tab', { name: 'Мышцы' }).click()
    await page.getByText('Сзади', { exact: true }).click()
    await page.getByText('Объём', { exact: true }).click()
    await expect(page.getByText('Объём за 7 дней')).toBeVisible()
    await bounds(page)
    for (const name of ['Дневник', 'Зал']) {
      await page.getByRole('tab', { name, exact: true }).click()
      await expect(page.locator('h1')).toContainText(name.toLowerCase() === 'зал' ? 'зал' : name)
      await bounds(page)
    }
    await page.reload()
    await expect(page.locator('h1')).toHaveText('Рычажный жим от груди')
    await expect(page.locator('.history-line')).toHaveCount(3)
  })
}

async function checkDock(page: Page) {
  const viewport = await page.locator('.app-scroll').boundingBox()
  const bar = await page.locator('.dock [role=tablist]').boundingBox()
  const timer = await page.locator('.rest').boundingBox()
  if (!bar || !viewport || !timer) throw new Error('Не видна панель отдыха или навигации')
  const bottom = viewport.y + viewport.height
  for (const box of [bar, timer]) {
    expect(box.y).toBeGreaterThanOrEqual(bottom)
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height + 1)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1)
  }
  expect(timer.y + timer.height <= bar.y || timer.x >= bar.x + bar.width).toBe(true)
}

test('Компактный симулятор · переходы из прокрученного раздела и посадка у края окна', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 495 })
  await page.goto('http://127.0.0.1:4175/')
  await expect(page.locator('.chat')).toBeInViewport()
  for (const [name, heading] of [
    ['Зал', 'Мой зал'],
    ['Мышцы', 'Карта мышц'],
    ['Дневник', 'Дневник'],
    ['Тренировка', 'Жим от груди сидя'],
  ]) {
    await bounds(page)
    await page.getByRole('tab', { name, exact: true }).click()
    await expect(page.locator('h1')).toHaveText(heading)
    await expect(page.locator('h1')).toBeInViewport({ ratio: 1 })
    await expect.poll(async () => Math.abs((await page.locator('.workspace').boundingBox())!.y)).toBeLessThan(1)
  }
  await page.getByRole('button', { name: /Тяга верхнего блока/ }).click()
  await expect(page.locator('h1')).toHaveText('Тяга верхнего блока')
  const seat = page.getByRole('button', { name: /Настроить посадку/ })
  const panel = page.getByRole('dialog', { name: 'Настройка посадки' })
  for (const block of ['start', 'center', 'end'] as const) {
    await seat.evaluate((el, block) => el.scrollIntoView({ block }), block)
    await seat.click()
    await expect(panel).toBeInViewport({ ratio: 1 })
    await expect(panel.getByText('Настройка посадки')).toBeInViewport({ ratio: 1 })
    await expect(panel.getByRole('button', { name: 'Сохранить' })).toBeInViewport({ ratio: 1 })
    if (block === 'center') {
      await panel.getByRole('combobox', { name: 'Сиденье' }).press('Tab')
      const pad = panel.getByRole('combobox', { name: 'Валик' })
      await expect(pad).toBeFocused()
      await expect(panel.getByRole('combobox')).toHaveCount(3)
      await expect(panel.getByRole('combobox', { name: 'Рукоять' })).toBeVisible()
      // Inspect the final pixel edges after the popover's scale animation.
      await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => {}))
      const geometry = await pad.evaluate((field) => {
        const form = field.closest('.setup-form')!
        const controls = [...form.querySelectorAll('[role=combobox]')]
        const section = form.closest('.setup-panel')!
        const viewport = form.getBoundingClientRect()
        const active = field.getBoundingClientRect()
        const actions = section.querySelector('.setup-actions')!.getBoundingClientRect()
        const aligned = (element: Element, reference: DOMRect) => {
          const rect = element.getBoundingClientRect()
          return Math.abs(rect.left - reference.left) < 1 && Math.abs(rect.right - reference.right) < 1
        }
        const style = getComputedStyle(field)
        const width = parseFloat(style.outlineWidth)
        const gap = Math.min(
          active.top - viewport.top,
          viewport.bottom - active.bottom,
          active.left - viewport.left,
          viewport.right - active.right,
        )
        return {
          controls: controls.every((el) => aligned(el, active)),
          rows: controls.every((el) => aligned(el.closest('.setup-field')!, actions)),
          focus: width > 0 && width + parseFloat(style.outlineOffset) <= gap,
        }
      })
      expect(geometry).toEqual({ controls: true, rows: true, focus: true })
      await pad.press('Enter')
      await expect(page.getByRole('listbox')).toBeInViewport({ ratio: 0.99 })
      await page.keyboard.press('Escape')
      await expect(pad).toHaveAttribute('aria-expanded', 'false')
      await expect(pad).toBeFocused()
      await expect(panel).toBeVisible()
    }
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(seat).toBeFocused()
  }
})

test('Низкое окно · изменение веса, обе панели таймера и крайние даты в дневнике', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 495 })
  await page.goto('/')
  const kg = page.locator('.stat-number').first().locator('span').first()
  await expect(kg).toHaveText('60')
  await page.getByRole('button', { name: '−2.5 кг', exact: true }).click()
  await expect(kg).toHaveText('57.5')
  await expect(page.getByRole('combobox', { name: 'Вес', exact: true })).toHaveAttribute('data-value', '57.5')
  const record = page.getByRole('button', { name: 'Записать подход' })
  await record.evaluate((el) => el.scrollIntoView({ block: 'end' }))
  await record.click()
  const toggle = page.getByRole('button', { name: 'Таймер отдыха' })
  await expect(toggle).toBeVisible()
  await expect(page.locator('.record')).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.advice')).toBeInViewport({ ratio: 1 })
  await checkDock(page)
  await toggle.click()
  await checkDock(page)
  for (const selector of ['.record', '.advice', '.history-line']) {
    const entry = page.locator(selector).last()
    await entry.evaluate((el) => el.scrollIntoView({ block: 'end' }))
    await expect(entry).toBeInViewport({ ratio: 1 })
    await checkDock(page)
  }
  await page.getByRole('tab', { name: 'Дневник' }).click()
  await expect(page.locator('h1')).toBeInViewport({ ratio: 1 })
  for (const section of ['Сила', 'Замеры']) {
    await page.getByText(section, { exact: true }).click()
    const chart = page.locator('.np-trend svg.recharts-surface')
    await expect(chart).toBeVisible()
    await expect
      .poll(() =>
        chart.evaluate((svg) => {
          const rect = svg.getBoundingClientRect()
          const dates = [...svg.querySelectorAll('text')].filter((node) =>
            /^\d{2}\.\d{2}$/.test(node.textContent ?? ''),
          )
          return (
            dates.length >= 2 &&
            dates.every((date) => {
              const box = date.getBoundingClientRect()
              return box.left >= rect.left && box.right <= rect.right && box.bottom <= rect.bottom
            })
          )
        }),
      )
      .toBe(true)
  }
})

test('Удаление последнего подхода оставляет выбранное упражнение и не возобновляет пропущенный отдых', async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 495 })
  await page.goto('/')
  const button = (name: string | RegExp) => page.getByRole('button', { name })
  await button('Записать подход').click()
  await button('Таймер отдыха').click()
  await button('Пропустить').click()
  await button(/Рычажная тяга с упором/).click()
  await button('Записать подход').click()
  await expect(button('Таймер отдыха')).toBeVisible()
  await button('Удалить подход 4').click()
  await expect(page.locator('.history-line')).toHaveCount(3)
  await expect(page.locator('h1')).toHaveText(/Рычажная тяга с упором/)
  await expect(button('Таймер отдыха')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.history-line')).toHaveCount(3)
  await expect(button('Таймер отдыха')).toHaveCount(0)
})

test.describe('Сенсорное завершение тренировки', () => {
  test.use({ viewport: { width: 430, height: 760 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })

  test('Прокрутка по надписи, короткая отмена и свайп с отклонением по вертикали', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Сенсорный ввод через CDP доступен в Chromium')
    await page.goto('/')
    const slide = page.locator('.finish-slide')
    const thumb = slide.locator('[data-glass-slide="thumb"]')
    const scroller = page.locator('.app-scroll')
    const client = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove', x: number, y: number) =>
      client.send('Input.dispatchTouchEvent', { type, touchPoints: [{ x, y }] })
    const release = (type: 'touchEnd' | 'touchCancel') =>
      client.send('Input.dispatchTouchEvent', { type, touchPoints: [] })
    const center = () => slide.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await expect(thumb).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await center()
    const track = await slide.boundingBox()
    if (!track) throw new Error('Не видна дорожка завершения')
    const scrollTop = () => scroller.evaluate((el) => el.scrollTop)
    const before = await scrollTop()
    const middle = track.x + track.width / 2
    await touch('touchStart', middle, track.y + track.height / 2)
    for (let i = 1; i <= 6; i++) await touch('touchMove', middle, track.y + track.height / 2 + i * 16)
    await expect.poll(scrollTop).toBeLessThan(before - 20)
    await release('touchCancel')

    await center()
    const knob = await thumb.boundingBox()
    if (!knob) throw new Error('Не виден бегунок завершения')
    const x = knob.x + knob.width / 2
    const y = knob.y + knob.height / 2
    const travel = track.width - track.height
    await touch('touchStart', x, y)
    await touch('touchMove', x + travel * 0.25, y)
    await expect.poll(async () => (await thumb.boundingBox())?.x).toBeGreaterThan(knob.x + 20)
    await release('touchEnd')
    await expect.poll(async () => (await thumb.boundingBox())?.x).toBeCloseTo(knob.x, 0)
    await expect(page.locator('h1')).toHaveText('Жим от груди сидя')

    // A diagonal start used to hand the gesture to the scrolling ancestor and fire pointercancel.
    await touch('touchStart', x, y)
    await touch('touchMove', x + 3, y + 13)
    await touch('touchMove', x + 6, y + 26)
    for (let i = 1; i <= 12; i++) await touch('touchMove', x + ((travel + 6) * i) / 12, y + 26)
    await release('touchEnd')
    await expect(page.locator('h1')).toHaveText('Тренировка завершена')
  })
})

test('Посадка, удаление с отменой, клавиатурное завершение и PNG', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Настроить посадку/ }).click()
  await pick(page, 'Сиденье', '7')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.getByRole('button', { name: /Сиденье 7/ })).toBeVisible()
  await page.getByRole('button', { name: 'Удалить подход 2' }).click()
  await expect(page.locator('.history-line')).toHaveCount(1)
  await page.getByRole('button', { name: 'Отменить' }).click()
  await expect(page.locator('.history-line')).toHaveCount(2)
  await page.getByRole('slider').press('End')
  await expect(page.locator('h1')).toHaveText('Тренировка завершена')
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Итоги PNG' }).click(),
  ])
  expect(file.suggestedFilename()).toMatch(/\.png$/)
  await page.getByRole('button', { name: 'Новая тренировка' }).click()
  await page.getByRole('button', { name: 'Начать тренировку' }).click()
  await expect(page.getByRole('heading', { name: 'Подход 1' })).toBeVisible()
})

test('Списки веса и повторов · клавиатура, длинная шкала и отмена вне меню', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto('/')
  await page.getByRole('button', { name: /Рычажная тяга с упором/ }).click()
  await expect(page.locator('h1')).toHaveText(/Рычажная тяга с упором/)
  const weight = page.getByRole('combobox', { name: 'Вес', exact: true })
  const list = page.getByRole('listbox', { name: 'Вес' })
  const original = await weight.getAttribute('data-value')
  await weight.press('Enter')
  const selected = list.getByRole('option', { selected: true })
  await expect(selected).toBeInViewport({ ratio: 0.99 })
  const total = Number(await selected.getAttribute('aria-setsize'))
  expect(total).toBeGreaterThan(100)
  expect(await list.getByRole('option').count()).toBeLessThan(total)
  await list.press('End')
  await expect(list.locator(`[aria-posinset="${total}"]`)).toBeInViewport({ ratio: 0.99 })
  await list.press('Home')
  await expect(list.locator('[aria-posinset="1"]')).toBeInViewport({ ratio: 0.99 })
  await page.locator('h1').click()
  await expect(list).toBeHidden()
  await expect(weight).toHaveAttribute('data-value', original!)
  const reps = page.getByRole('combobox', { name: 'Повторы' })
  await reps.press('Enter')
  const options = page.getByRole('listbox', { name: 'Повторы' })
  await options.press('Home')
  await options.press('ArrowDown')
  await options.press('Enter')
  await expect(options).toBeHidden()
  await expect(reps).toHaveAttribute('data-value', '2')
  await expect(reps).toBeFocused()
})

test('Автономный файл работает с диска и не отправляет HTTP-запросов', async ({ page }) => {
  const urls: string[] = []
  page.on('request', (req) => {
    if (req.url().startsWith('http')) urls.push(req.url())
  })
  await page.context().setOffline(true)
  await page.goto(pathToFileURL('release/NextPin.html').href)
  await page.getByRole('button', { name: 'Записать подход' }).click()
  await expect(page.getByRole('button', { name: 'Таймер отдыха' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Таймер отдыха' })).toBeVisible()
  await expect(page.locator('.history-line')).toHaveCount(3)
  await page.getByRole('tab', { name: 'Дневник' }).click()
  await expect(page.getByRole('heading', { name: 'Итоги месяца' })).toBeVisible()
  expect(urls).toEqual([])
})

test('Симулятор · чат, несинхронизированный подход и восстановление сети', async ({ page }) => {
  const messages: string[] = []
  page.on('request', (r) => {
    if (!r.url().startsWith('http://127.0.0.1:4175/')) messages.push(r.url())
  })
  await page.goto('http://127.0.0.1:4175/')
  await expect(page.locator('.history-line')).toHaveCount(2)
  await page.getByRole('textbox', { name: 'Сообщение' }).fill('верхний блок 57.5х10 рабочий сиденье 4')
  await page.getByRole('button', { name: 'Отправить' }).click()
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.locator('.history-line')).toHaveCount(3)
  await expect(page.locator('h1')).toContainText('верхнего блока')
  // The server commits, but the reply body is lost. The browser must retry the same id.
  await page.route('**/api/operation', async (route) => {
    await route.fetch()
    await route.fulfill({ status: 204 })
  })
  await page.locator('#mini-app').getByRole('button', { name: 'Записать подход' }).click()
  await expect(page.locator('.history-line')).toHaveCount(4)
  await expect(page.locator('.sync')).toContainText('Нет связи')
  await page.unroute('**/api/operation')
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.locator('.sync')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.history-line')).toHaveCount(4)
  const response = await page.request.get('http://127.0.0.1:4175/api/state')
  expect((await response.json()).diary.sessions.at(-1).sets).toHaveLength(4)
  expect(messages).toEqual([])
})

test('Отмена жеста и замены, изменение упражнения, поиск и настройка блока', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/')
  const thumb = page.getByRole('slider')
  await thumb.scrollIntoViewIfNeeded()
  const rect = await thumb.boundingBox()
  if (!rect) throw new Error('Нет ползунка')
  await page.mouse.move(rect.x + 18, rect.y + rect.height / 2)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * 0.28, rect.y + rect.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect(page.locator('h1')).toHaveText('Жим от груди сидя')
  await page.getByRole('button', { name: /Рычажная тяга с упором/ }).click()
  await expect(page.locator('h1')).toHaveText(/Рычажная тяга с упором/)
  await pick(page, 'Вес', '95', '95 кг')
  await expect(page.locator('.disc').first()).toBeVisible()
  const swap = page.getByRole('button', { name: 'Тренажёр занят' })
  await swap.click()
  await expect(page.locator('.swap-panel')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.swap-panel')).toBeHidden()
  await expect(swap).toBeFocused()
  await expect(page.getByRole('combobox', { name: 'Вес', exact: true })).toHaveAttribute('data-value', '95')
  await page.getByRole('tab', { name: 'Зал' }).click()
  const search = page.getByRole('combobox', { name: 'Поиск по залу' })
  await search.fill('кроссовер')
  await page.getByRole('option', { name: /Сведение рук в двойном/ }).click()
  await expect(page.locator('h1')).toContainText('двойном')
  await page.getByRole('button', { name: /Настроить блок/ }).click()
  await pick(page, 'Ролик', '18')
  await pick(page, 'Рукоять', 'Манжета')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.getByRole('button', { name: /Ролик 18 · Манжета/ })).toBeVisible()
  await bounds(page)
})

test('Свой тренажёр, импорт, сброс демо и отмена удаления данных', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto('/')
  await page.getByRole('tab', { name: 'Зал' }).click()
  await page.getByRole('button', { name: 'Свой тренажёр' }).click()
  const name = 'Протяжка с дополнительным упором и длинной рукоятью'
  await page.getByLabel('Название').fill(name)
  await pick(page, 'Движение и механизм', 'pulldown', 'Тяга верхнего блока')
  await page.getByLabel(/Микровес, кг/).fill('0')
  await page.getByRole('button', { name: 'Создать' }).click()
  await page.getByRole('button', { name: new RegExp(name) }).click()
  await expect(page.locator('h1')).toHaveText(name)
  await expect(page.getByRole('switch')).toHaveCount(0)
  await bounds(page)
  await page.getByRole('button', { name: 'Настройки' }).click()
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'CSV' }).click()])
  await page.getByText('Сбросить демо', { exact: true }).click()
  await page.getByRole('button', { name: 'Отмена', exact: true }).click()
  await expect(page.locator('[role=alertdialog]')).toHaveCount(0)
  await page.getByText('Сбросить демо', { exact: true }).click()
  await page.getByRole('button', { name: 'Сбросить', exact: true }).click()
  await expect(page.locator('h1')).toHaveText('Жим от груди сидя')
  await page.getByRole('button', { name: 'Настройки' }).click()
  await page.locator('input[type=file]').setInputFiles(await file.path())
  await page.getByText('Импортировать копию', { exact: true }).click()
  await page.getByRole('button', { name: 'Импортировать', exact: true }).click()
  await expect(page.getByRole('button', { name: new RegExp(name) })).toBeAttached()
})

test('Компактный чат · черновик виден целиком, переходы к плану и настройкам', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 495 })
  await page.goto('http://127.0.0.1:4175/')
  const chat = page.locator('.chat')
  await expect(chat).toBeInViewport({ ratio: 0.99 })
  await chat.getByRole('textbox', { name: 'Сообщение' }).fill('верхний блок 57.5х10 рабочий сиденье 4')
  await page.getByRole('button', { name: 'Отправить' }).click()
  const save = chat.getByRole('button', { name: 'Сохранить', exact: true })
  await expect(save).toBeVisible()
  await expect(chat.locator('.bubble').last()).toBeInViewport({ ratio: 1 })
  await page.getByRole('button', { name: 'Mini App' }).click()
  await expect(page.locator('h1')).toBeInViewport({ ratio: 1 })
  const plan = page.getByRole('button', { name: /План ·/ })
  const heading = page.locator('h1')
  const initial = await heading.boundingBox()
  await plan.click()
  const menu = page.locator('.plan-menu')
  await expect(menu).toBeInViewport({ ratio: 1 })
  await expect.poll(() => heading.boundingBox()).toEqual(initial)
  await menu.getByRole('option', { name: /Тяга верхнего блока/ }).click()
  await expect(heading).toHaveText('Тяга верхнего блока')
  await expect(menu).toBeHidden()
  await plan.click()
  await menu.getByRole('button', { name: 'Открыть весь план' }).click()
  await expect(page.locator('#exercise-plan').getByRole('heading', { name: 'План тренировки' })).toBeInViewport({
    ratio: 1,
  })
  await page.getByRole('tab', { name: 'Тренировка' }).click()
  await expect(page.locator('h1')).toBeInViewport({ ratio: 1 })
  await page.getByRole('button', { name: 'Чат', exact: true }).click()
  await expect(save).toBeInViewport({ ratio: 1 })
  await page.getByRole('tab', { name: 'Тренировка' }).click()
  await expect(page.locator('h1')).toBeInViewport({ ratio: 1 })
  await page.getByRole('button', { name: 'Настройки' }).click()
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.chat')).not.toBeInViewport({ ratio: 0.05 })
})

test('Дневник · длинный список, проверка замера и сохранение черновика', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/')
  await page.getByRole('tab', { name: 'Дневник' }).click()
  await page.getByText('Сила', { exact: true }).click()
  const exercise = page.getByRole('combobox', { name: 'Упражнение' })
  for (const [width, height] of [
    [320, 640],
    [480, 495],
  ]) {
    await page.setViewportSize({ width, height })
    await exercise.click()
    const panel = page.locator('.picker-panel:visible')
    await expect(panel).toBeInViewport({ ratio: 0.99 })
    await expect.poll(() => panel.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
    const last = panel.getByRole('option').last()
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport({ ratio: 0.99 })
    await expect(page.getByPlaceholder('Найти упражнение')).toBeInViewport({ ratio: 0.99 })
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(exercise).toBeFocused()
  }
  await page.getByText('Замеры', { exact: true }).click()
  await page.getByRole('button', { name: 'Добавить', exact: true }).click()
  const weight = page.locator('input[name=bodyKg]')
  const save = page.getByRole('button', { name: 'Сохранить', exact: true })
  await save.click()
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Укажите вес тела')
  await weight.fill('78,4')
  await page.locator('input[name=muscleKg]').fill('70')
  await page.locator('input[name=fatPct]').fill('25')
  await save.click()
  await expect(page.getByRole('main').getByRole('alert')).toContainText('без жира')
  await page.getByText('История', { exact: true }).click()
  await page.getByText('Замеры', { exact: true }).click()
  await expect(weight).toHaveValue('78,4')
  await page.locator('input[name=muscleKg]').fill('35,5')
  await save.click()
  await expect(page.locator('.np-measures .np-trend strong')).toHaveText('78,4')
})

test('Зал · фильтр, настройка списка и проверка шага', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto('/')
  await page.getByRole('tab', { name: 'Зал', exact: true }).click()
  await page.getByText('Низ', { exact: true }).click()
  const list = page.locator('.equipment-list .catalog-item')
  const count = await list.count()
  expect(count).toBeGreaterThan(2)
  await expect(page.locator('.directory-heading h2 span')).toHaveText(String(count))
  await page.getByRole('button', { name: 'Настроить зал' }).click()
  await list.first().click()
  await expect(list.first()).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: 'Готово' }).click()
  await expect(list).toHaveCount(count - 1)
  await page.getByRole('button', { name: 'Свой тренажёр' }).click()
  await page.getByLabel('Название').fill('Мой жим')
  const micro = page.getByLabel('Микровес, кг')
  await micro.fill('5')
  await expect(page.getByRole('button', { name: 'Создать' })).toBeDisabled()
  await expect(page.locator('.custom-station [role=status]')).toContainText('меньше шага')
  await page.getByRole('button', { name: 'Настройки' }).click()
  await page.getByRole('button', { name: 'Закрыть настройки' }).click()
  await expect(micro).toHaveValue('5')
  await expect(page.getByLabel('Название')).toHaveValue('Мой жим')
})

test('Импорт JSON · неверная копия, повторный выбор и подтверждение', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/')
  await page.getByRole('button', { name: 'Настройки' }).click()
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'JSON' }).click()])
  const input = page.locator('input[type=file]')
  await input.setInputFiles({ name: 'поврежденная.json', mimeType: 'application/json', buffer: Buffer.from('{') })
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Не удалось прочитать копию')
  await expect(page.getByRole('button', { name: 'Импортировать копию' })).toHaveCount(0)
  await input.setInputFiles(await file.path())
  await expect(page.locator('.backup-file')).toContainText('Тренировок — 29')
  await page.getByText('Импортировать копию', { exact: true }).click()
  await page.getByRole('button', { name: 'Импортировать', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Жим от груди сидя', level: 1 })).toBeVisible()
})

test('Мышцы · выбор группы из списка возвращает к подсвеченной стороне', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 495 })
  await page.goto('/')
  await page.getByRole('tab', { name: 'Мышцы' }).click()
  await page.getByText('Объём', { exact: true }).click()
  const muscle = page.getByRole('button', { name: /^Ягодицы,/ })
  await muscle.click()
  await expect(muscle).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.np-map-readout h2')).toHaveText('Ягодицы')
  await expect(page.locator('.np-map-readout')).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.np-map-body [data-selected]').first()).toBeInViewport()
  await expect(page.getByRole('radio', { name: 'Сзади' })).toHaveAttribute('aria-checked', 'true')
})

test('Альбомный режим · таймер, замена и поля посадки с касаниями', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 667, height: 375 }, hasTouch: true, isMobile: true })
  try {
    await page.goto('/')
    const button = (name: string | RegExp) => page.getByRole('button', { name })
    await button('Записать подход').tap()
    await button('Таймер отдыха').tap()
    await checkDock(page)
    await button('Тренажёр занят').tap()
    const swap = page.locator('.swap-panel')
    const cancel = swap.getByRole('button', { name: 'Отмена' })
    await expect(swap).toBeInViewport({ ratio: 0.99 })
    await expect(cancel).toBeInViewport({ ratio: 1 })
    await cancel.tap()
    await expect(swap).toBeHidden()
    await button(/Настроить посадку/).tap()
    await expect(page.locator('.setup-panel')).toBeInViewport({ ratio: 0.99 })
    const back = page.getByRole('combobox', { name: 'Спинка' })
    await back.tap()
    await expect(page.locator('.picker-panel:visible')).toBeInViewport({ ratio: 0.99 })
    await page.getByRole('option', { name: '6', exact: true }).tap()
    await expect(back).toHaveAttribute('data-value', '6')
    await expect(page.locator('.setup-actions')).toBeInViewport({ ratio: 1 })
    await checkDock(page)
    await button(/^Сохранить$/).tap()
    await expect(button(/Сиденье 4 · Спинка 6/)).toBeVisible()
  } finally {
    await page.close()
  }
})

test('Новый профиль Telegram · пустые разделы и согласие на ИИ с локальными ответами', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  const diary = emptyDiary()
  let revision = 100
  let questions = 0
  let acknowledge!: () => void
  const pending = new Promise<void>((resolve) => {
    acknowledge = resolve
  })
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/ai') {
      questions++
      await route.fulfill({ json: { answer: 'Есть записи о тренировке.', sourceSessionIds: [diary.sessions[0].id] } })
      return
    }
    if (url.pathname === '/api/operation') {
      const { action } = route.request().postDataJSON()
      if (action.type !== 'consent') throw new Error('Неожиданная операция')
      diary.aiConsent = action.value
      revision++
      await pending
    }
    await route.fulfill({ json: { diary, revision } })
  })
  await page.route('http://127.0.0.1:4173/', async (route) => {
    const response = await route.fetch()
    const html = (await response.text()).replace(
      '<head>',
      '<head><meta name="mode" content="telegram"><meta name="assistant" content="gigachat">',
    )
    await route.fulfill({ response, body: html })
  })
  await page.addInitScript(() => {
    Object.assign(window, {
      Telegram: {
        WebApp: {
          ready() {},
          expand() {},
          isVersionAtLeast: () => true,
          disableVerticalSwipes() {
            document.documentElement.dataset.swipesDisabled = 'true'
          },
          setHeaderColor(color: string) {
            document.documentElement.dataset.headerColor = color
          },
          initData: new URLSearchParams({ user: JSON.stringify({ id: 782 }) }).toString(),
        },
      },
    })
  })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Первая тренировка' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-swipes-disabled', 'true')
  await expect(page.locator('html')).toHaveAttribute('data-header-color', '#080A0F')
  await page.getByRole('tab', { name: 'Мышцы' }).click()
  await expect(page.getByText('Запишите первый подход', { exact: false })).toBeVisible()
  await page.getByRole('tab', { name: 'Дневник' }).click()
  await expect(page.getByText(/Здесь появятся итоги/)).toBeVisible()
  await page.getByRole('button', { name: 'Настройки' }).click()
  const toggle = page.getByRole('switch', { name: /Разрешаю передачу/ })
  await expect(page.getByRole('heading', { name: 'GigaChat' })).toBeVisible()
  await expect(page.getByText(/на платформе Cloud.ru/)).toBeVisible()
  await expect(toggle).not.toBeChecked()
  await expect(page.getByRole('textbox')).toHaveCount(0)
  expect(questions).toBe(0)
  const contentTop = () => page.locator('.settings-title').evaluate((el: HTMLElement) => el.offsetTop)
  const top = await contentTop()
  await toggle.click()
  await expect(page.locator('.sync-pending')).toContainText('Синхронизация · 1')
  expect(await contentTop()).toBe(top)
  acknowledge()
  await expect(page.locator('.sync-pending')).toHaveCount(0)
  expect(await contentTop()).toBe(top)
  await expect(page.getByText(/завершите хотя бы одну тренировку с подходами/)).toBeVisible()
  await expect(page.getByRole('textbox')).toHaveCount(0)
  await expect.poll(() => diary.aiConsent).toBe(true)
  await expect(page.locator('.sync')).toHaveCount(0)
  diary.sessions = seed()
    .sessions.filter((s) => s.endedAt)
    .slice(0, 1)
  revision++
  await page.reload()
  await page.getByRole('button', { name: 'Настройки' }).click()
  await expect(toggle).toBeChecked()
  expect(questions).toBe(0)
  await page.getByRole('textbox').fill('Что в дневнике?')
  await page.getByRole('button', { name: 'Отправить' }).click()
  await expect(page.getByText(/Есть записи о тренировке/)).toContainText(diary.sessions[0].name)
  expect(questions).toBe(1)
  await toggle.click()
  await expect(page.getByRole('textbox')).toHaveCount(0)
})
