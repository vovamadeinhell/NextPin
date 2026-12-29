import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { decode } from '../src/backup'
import { seed } from '../src/domain/seed'

async function openTelegram(page: Page) {
  const diary = seed()
  await page.route('**/api/state*', (route) =>
    new URL(route.request().url()).search
      ? route.fulfill({ status: 204 })
      : route.fulfill({ json: { diary, revision: 1 } }),
  )
  await page.route('http://127.0.0.1:4173/', async (route) => {
    const response = await route.fetch()
    const body = (await response.text()).replace('<head>', '<head><meta name="mode" content="telegram">')
    return route.fulfill({ response, body })
  })
  await page.addInitScript(() => {
    const initData = new URLSearchParams({ user: JSON.stringify({ id: 72 }) }).toString()
    Object.assign(window, { Telegram: { WebApp: { ready() {}, expand() {}, initData } } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Настройки' }).click()
  return diary
}

test('Telegram · тихая блокировка загрузки оставляет имя и альтернативы без отправки дневника', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  const posts: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET') posts.push(request.url())
  })
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined })
    HTMLAnchorElement.prototype.click = () => {}
    Object.defineProperties(navigator, {
      canShare: { value: () => true },
      share: {
        value: async ({ files }: ShareData) => {
          document.title = files![0].name
          throw new DOMException('cancel', 'AbortError')
        },
      },
      clipboard: { value: undefined },
    })
  })
  const diary = await openTelegram(page)
  await page.getByRole('button', { name: 'JSON' }).click()
  const status = page.locator('.export-result [role=status]')
  await expect(status).toBeInViewport()
  await expect(status).toContainText(/nextpin-\d{4}-\d{2}-\d{2}\.json/)
  await expect(status).toContainText('Проверьте «Загрузки»')
  await expect(page).not.toHaveTitle(/\.json$/)
  await page.getByRole('button', { name: 'Системное меню' }).click()
  await expect(page).toHaveTitle(/\.json$/)
  await expect(status).toContainText('Действие отменено')
  await page.getByRole('button', { name: 'Скопировать текст' }).click()
  const text = page.getByRole('textbox', { name: 'Текст копии' })
  expect(decode(await text.inputValue())).toEqual(diary)
  expect(await page.locator('.app-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await page.locator('.export-result').getByRole('button', { name: 'Скрыть' }).click()
  await expect(text).toHaveCount(0)
  expect(posts).toEqual([])
})

test('Telegram · подтверждение только после записи файла, отмена не запускает скачивание', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      showSaveFilePicker: async ({ suggestedName }: { suggestedName: string }) => {
        if (suggestedName.endsWith('.csv')) throw new DOMException('cancel', 'AbortError')
        return {
          name: 'Копия.json',
          createWritable: async () => ({
            write: async (file: File) => {
              window.name = await file.text()
            },
            close: () => new Promise<void>((resolve) => window.addEventListener('finish-save', () => resolve())),
          }),
        }
      },
    })
  })
  const downloads: string[] = []
  page.on('download', (file) => downloads.push(file.suggestedFilename()))
  const diary = await openTelegram(page)
  const status = page.locator('.export-result [role=status]')
  await page.getByRole('button', { name: 'JSON' }).click()
  await page.waitForFunction(() => !!window.name)
  expect(decode(await page.evaluate(() => window.name))).toEqual(diary)
  await expect(status).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('finish-save')))
  await expect(status).toHaveText('Файл сохранён · Копия.json')
  await page.getByRole('button', { name: 'CSV' }).click()
  await expect(status).toContainText('Сохранение отменено')
  expect(downloads).toEqual([])
})

test('Браузер · CSV и явно скопированный текст содержат одну и ту же копию', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          window.name = text
        },
      },
    })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Настройки' }).click()
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'CSV' }).click()])
  expect(file.suggestedFilename()).toMatch(/^nextpin-\d{4}-\d{2}-\d{2}\.csv$/)
  expect(await page.evaluate(() => window.name)).toBe('')
  await page.getByRole('button', { name: 'Скопировать текст' }).click()
  await expect(page.locator('.export-result')).toContainText('Текст скопирован')
  expect(await page.evaluate(() => window.name)).toBe(await readFile(await file.path(), 'utf8'))
})
