import { once } from 'node:events'
import { expect, test } from '@playwright/test'
import { assistant } from '../server/assistant.ts'
import { createHttpServer } from '../server/http.ts'
import { Journal } from '../server/store.ts'
import { active } from '../src/state.ts'

test('Кнопки бота · первый подход без ввода текста, повторного сохранения и лишних сообщений', async ({ page }) => {
  const journal = new Journal(':memory:')
  const server = createHttpServer(journal, { mode: 'simulator' }, assistant())
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected a local TCP port')
    await page.setViewportSize({ width: 320, height: 495 })
    await page.goto('http://127.0.0.1:' + address.port)
    const chat = page.locator('.chat')
    const button = (name: string | RegExp) => chat.getByRole('button', { name, exact: true })
    await expect(chat.getByRole('textbox')).toHaveValue('')
    await button('Записать подход').click()
    await button('Спина').click()
    await button('Тяга верхнего блока').click()
    await button('+1').click()
    await expect(button('Записать')).toBeEnabled()
    await expect(chat.locator('.bubble')).toHaveCount(1)
    expect(await chat.locator('.feed').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    expect(journal.read(1).diary.sessions).toHaveLength(0)

    // Simulate a second tap while the first request is still in flight.
    let attempts = 0
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/api/chat', async (route) => {
      attempts++
      await held
      await route.continue()
    })
    try {
      const save = button('Записать')
      await save.click()
      await expect(save).toBeDisabled()
      await save.dispatchEvent('click')
    } finally {
      release()
    }
    await expect(button(/^Ещё подход/)).toBeVisible()
    await expect(button('Завершить')).toBeVisible()
    await expect(chat.locator('.bubble')).toHaveCount(1)
    expect(attempts).toBe(1)
    const sets = active(journal.read(1).diary)?.sets
    expect(sets).toHaveLength(1)
    expect(sets?.[0].stationId).toBe('pulldown')
    await expect(page.locator('#mini-app h1')).toHaveText('Тяга верхнего блока')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    journal.close()
  }
})
