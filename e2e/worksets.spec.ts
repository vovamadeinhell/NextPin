import { test, expect, type Page } from '@playwright/test'
import { emptyDiary } from '../src/state'
import { once } from 'node:events'
import { assistant } from '../server/assistant'
import { createHttpServer } from '../server/http'
import { Journal } from '../server/store'

function example() {
  const diary = emptyDiary()
  const stationId = 'chest-press'
  const at = Date.UTC(2025, 11, 15, 11, 30)
  const set = { stationId, bodyKg: 80, reps: 10, effort: 'work' as const }
  diary.sessions.push(
    {
      id: 'before',
      startedAt: at - 60000,
      endedAt: at + 60000,
      name: 'Предыдущая',
      stationIds: [stationId],
      sets: [
        { ...set, id: 'first', at, kg: 50 },
        { ...set, id: 'warm', kg: 30, at: at + 30000, warmup: true },
      ],
    },
    {
      id: 'today',
      startedAt: at + 3600000,
      name: 'Верх',
      stationIds: [stationId, 'pulldown', 'plate-row'],
      goals: { [stationId]: { sets: 1, minReps: 8, maxReps: 12, rest: 30 } },
      sets: [],
    },
  )
  return diary
}
async function start(page: Page, initial = example()) {
  await page.clock.install({ time: new Date('2025-12-16T12:00:00Z') })
  await page.addInitScript((diary) => {
    const key = 'nextpin.v1.demo'
    if (!localStorage.getItem(key))
      localStorage.setItem(key, JSON.stringify({ base: { revision: 1, diary }, pending: [] }))
  }, initial)
  await page.goto('/')
  await expect(page.locator('.previous-result')).toContainText('50 кг × 10')
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function field(page: Page, label: string, value: string) {
  const editor = page.locator('.set-editor')
  await expect(editor).toBeInViewport({ ratio: 0.98 })
  await editor.getByRole('combobox', { name: label, exact: true }).tap()
  await page.locator('.picker-panel').getByRole('option', { name: value, exact: true }).tap()
  await expect(page.locator('.picker-panel')).toBeHidden()
}
test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true })
test.describe('Дата тренировки после полуночи', () => {
  test.use({ timezoneId: 'Europe/Moscow' })
  test('В прошлый раз, рабочие веса и история показывают один день', async ({ page }) => {
    const diary = example()
    const previous = diary.sessions[0]
    previous.startedAt = Date.UTC(2025, 11, 14, 20, 50) // 23:50
    previous.sets[0].at = Date.UTC(2025, 11, 14, 21, 5) // 00:05
    previous.sets[1].at = previous.sets[0].at + 30000
    previous.endedAt = previous.sets[1].at + 30000
    await start(page, diary)
    await expect(page.locator('.previous-result')).toContainText('14 дек')
    await button(page, 'Записать подход').tap()
    await page.getByRole('slider').press('End')
    await expect(page.locator('.review-comparison small').first()).toContainText('14 дек')
    await expect(page.locator('.session-comparison')).toContainText('14 дек')
    await page.getByRole('tab', { name: 'Дневник' }).tap()
    await page.getByText('История', { exact: true }).tap()
    await expect(page.locator('.np-log').filter({ hasText: 'Предыдущая' }).locator('.np-log-day')).toHaveText('14')
  })
})

test('Разминка не выполняет план, рабочий подход переводит к следующему упражнению только после отдыха', async ({
  page,
}) => {
  await start(page)
  await button(page, 'Разминка').tap()
  await button(page, '−5 кг').tap()
  await button(page, 'Записать разминку').tap()
  await expect(page.locator('.history-line')).toContainText('Разминка')
  await expect(page.locator('.set-title')).toContainText('Подход 1 из 1')
  await expect(page.locator('.plan-count').first()).toHaveText('0/1')
  await expect(page.getByRole('combobox', { name: 'Вес', exact: true })).toHaveAttribute('data-value', '50')
  await page.clock.fastForward(32000)
  await expect(page.getByRole('timer')).toHaveCount(0)
  await expect(page.locator('h1')).toHaveText('Жим от груди сидя')
  await button(page, 'Записать подход').tap()
  await expect(page.locator('.advice')).toContainText('После отдыха')
  await expect(page.locator('.advice')).toContainText('Тяга верхнего блока')
  await button(page, 'Таймер отдыха').tap()
  await button(page, '+30 с').tap()
  await page.clock.fastForward(32000)
  await expect(page.locator('h1')).toHaveText('Жим от груди сидя')
  await page.clock.fastForward(31000)
  await expect(page.getByRole('timer')).toHaveCount(0)
  await expect(page.locator('h1')).toHaveText('Тяга верхнего блока')
  await expect(page.locator('h1')).toBeInViewport()
  await expect(page.locator('.history-line')).toHaveCount(2)
})

test('Изменение разминки, исправление дискомфорта и правка прошлой тренировки из истории', async ({ page }) => {
  await start(page)
  await button(page, 'Разминка').tap()
  await button(page, 'Записать разминку').tap()
  await button(page, 'Изменить подход 1').tap()
  await field(page, 'Повторы', '9')
  await field(page, 'Вес', '55 кг')
  await field(page, 'Тип подхода', 'Рабочий')
  await field(page, 'Усилие', 'Дискомфорт')
  await button(page, 'Сохранить').tap()
  await expect(page.locator('.history-line')).toContainText('55 кг × 9')
  await expect(page.locator('.history-line')).not.toContainText('Разминка')
  await expect(page.locator('.exercise-stop')).toBeVisible()
  await expect(page.getByRole('timer')).toHaveCount(0)
  await button(page, 'Изменить подход 1').tap()
  await field(page, 'Усилие', 'Рабочий')
  await button(page, 'Сохранить').tap()
  await expect(page.locator('.set-title')).toContainText('Подход 2')
  await page.getByRole('tab', { name: 'Дневник' }).tap()
  await page.getByText('История', { exact: true }).tap()
  const row = page.locator('.np-log')
  await row.locator('summary').tap()
  await row.getByRole('button', { name: 'Изменить подход 1' }).tap()
  await field(page, 'Повторы', '8')
  await button(page, 'Сохранить').tap()
  await expect(row.locator('.np-set').first()).toContainText('50 кг × 8')
  await page.reload()
  await expect(page.locator('.previous-result')).toContainText('50 кг × 8')
  await expect(page.locator('.history-line')).toContainText('55 кг × 9')
  await expect(page.getByRole('timer')).toHaveCount(0)
})
test('Остаться и ручной выбор упражнения отменяют автоматический переход', async ({ page }) => {
  await start(page)
  await button(page, 'Записать подход').tap()
  await button(page, 'Остаться').tap()
  await page.reload()
  await expect(page.getByRole('timer')).toHaveCount(1)
  await expect(button(page, 'Остаться')).toHaveCount(0)
  await page.clock.fastForward(32000)
  await expect(page.locator('h1')).toHaveText('Жим от груди сидя')
  await button(page, 'Записать подход').tap()
  await page.locator('.plan-jump').tap()
  await page.getByRole('option', { name: /Рычажная тяга с упором/ }).tap()
  await page.clock.fastForward(32000)
  await expect(page.getByRole('timer')).toHaveCount(0)
  await expect(page.locator('h1')).toHaveText(/Рычажная тяга с упором/)
})
async function withSimulator(page: Page, initial: typeof example, check: (journal: Journal) => Promise<void>) {
  const journal = new Journal(':memory:', initial)
  const server = createHttpServer(journal, { mode: 'simulator' }, assistant())
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error('Нет адреса симулятора')
    await page.goto('http://127.0.0.1:' + addr.port)
    await check(journal)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    journal.close()
  }
}

test('Уведомления включаются вручную, пропуск снимает напоминание на сервере', async ({ page }) => {
  await withSimulator(page, example, async (journal) => {
    await button(page, 'Настройки').tap()
    const toggle = page.getByRole('switch', { name: 'Напоминать в Telegram' })
    await expect(toggle).not.toBeChecked()
    await toggle.tap()
    await expect.poll(() => journal.read(1).diary.restNotifications).toBe(true)
    await button(page, 'Закрыть настройки').tap()
    await page.locator('#mini-app .record').tap()
    await button(page, 'Таймер отдыха').tap()
    await button(page, '+30 с').tap()
    const current = () => journal.read(1).diary.sessions.at(-1)!
    await expect.poll(() => current().restUntil).toBeGreaterThan(Date.now() + 40000)
    const deadline = current().restUntil!
    await button(page, 'Пропустить').tap()
    await expect.poll(() => current().restUntil).toBe(0)
    expect(journal.takeRestNotifications(deadline)).toEqual([])
    await expect(page.locator('#mini-app h1')).toHaveText('Жим от груди сидя')
    await expect(page.getByText('Отдых завершён')).toHaveCount(0)
  })
})

test('−15 с до нуля после третьего рабочего подхода завершает отдых ровно один раз', async ({ page }) => {
  function afterTwoSets() {
    const diary = example()
    diary.restNotifications = true
    const session = diary.sessions.at(-1)!
    session.goals!['chest-press'].sets = 3
    for (const i of [1, 2]) {
      session.sets.push({
        id: 'work-' + i,
        stationId: 'chest-press',
        kg: 50,
        reps: 10,
        bodyKg: 80,
        effort: 'work',
        at: session.startedAt + i * 60000,
      })
    }
    return diary
  }
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'vibrate', {
      value: () => sessionStorage.setItem('rest-signals', String(Number(sessionStorage.getItem('rest-signals')) + 1)),
    })
  })
  await withSimulator(page, afterTwoSets, async (journal) => {
    const app = page.locator('#mini-app')
    const current = () => journal.read(1).diary.sessions.at(-1)!
    const signals = () => page.evaluate(() => sessionStorage.getItem('rest-signals'))
    await expect(app.locator('.set-title')).toContainText('Подход 3 из 3')
    await app.locator('.record').tap()
    await expect(app.locator('.advice')).toContainText('Тяга верхнего блока')
    await expect.poll(() => current().sets.length).toBe(3)
    await button(page, 'Таймер отдыха').tap()
    await button(page, '−15 с').tap()
    const deadline = current().sets.at(-1)!.at + 15000
    await expect.poll(() => current().restUntil).toBe(deadline)
    await expect(page.getByRole('timer')).toBeVisible()
    await expect(app.locator('h1')).toHaveText('Жим от груди сидя')
    await button(page, '−15 с').tap()
    await expect(app.locator('h1')).toHaveText('Тяга верхнего блока')
    await expect(page.getByRole('timer')).toHaveCount(0)
    await expect.poll(() => current().restUntil).toBe(0)
    expect(journal.takeRestNotifications(deadline)).toEqual([])
    expect(await signals()).toBe('1')
    await page.reload()
    await expect(app.locator('h1')).toHaveText('Тяга верхнего блока')
    await expect(page.getByRole('timer')).toHaveCount(0)
    await expect(page.getByText('Отдых завершён')).toHaveCount(0)
    expect(await signals()).toBe('1')
  })
})

test('Остаться сохраняет упражнение, даже если отдых сокращён до нуля', async ({ page }) => {
  await start(page)
  await button(page, 'Записать подход').tap()
  await button(page, 'Остаться').tap()
  await button(page, 'Таймер отдыха').tap()
  await button(page, '−15 с').tap()
  await button(page, '−15 с').tap()
  await expect(page.getByRole('timer')).toHaveCount(0)
  await expect(page.getByText('Отдых завершён', { exact: true }).first()).toBeVisible()
  await expect(page.locator('h1')).toHaveText('Жим от груди сидя')
})

test('Возврат из уведомления после окончания отдыха открывает следующий тренажёр без повторного сигнала', async ({
  page,
}) => {
  const diary = example()
  const session = diary.sessions.at(-1)!
  session.sets.push({
    stationId: 'chest-press',
    id: 'logged',
    at: Date.now() - 45000,
    bodyKg: 80,
    kg: 50,
    effort: 'work',
    reps: 10,
  })
  await page.addInitScript((diary) => {
    localStorage.setItem('nextpin.v1.demo', JSON.stringify({ base: { revision: 1, diary }, pending: [] }))
  }, diary)
  await page.goto('/')
  await expect(page.locator('h1')).toHaveText('Тяга верхнего блока')
  await expect(page.getByRole('timer')).toHaveCount(0)
  await expect(page.getByText('Отдых завершён')).toHaveCount(0)
})
