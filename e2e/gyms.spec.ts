import { expect, test, type Page } from '@playwright/test'
import { emptyDiary } from '../src/state'

test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const picker = (page: Page) => page.getByRole('combobox', { name: 'Текущий зал' })
const station = (page: Page) => page.locator('#station-chest-press')
const photoPanel = (page: Page) => page.locator('.station-photo')
const stars = (page: Page) => button(page, 'Избранные упражнения')

async function open(page: Page) {
  await page.getByRole('tab', { name: 'Зал', exact: true }).tap()
  await expect(page.locator('h1')).toHaveText('Мой зал')
}
async function addGym(page: Page) {
  await button(page, 'Добавить зал').tap()
  const create = button(page, 'Создать зал')
  await expect(create).toBeDisabled()
  await page.getByLabel('Название зала').fill('Центральный')
  await create.tap()
  await expect(picker(page)).toHaveText('Центральный')
}
async function changeGym(page: Page, name: string) {
  await picker(page).tap()
  const list = page.getByRole('listbox', { name: 'Текущий зал' })
  await list.getByRole('option', { name, exact: true }).tap()
  await expect(list).toBeHidden()
  await expect(picker(page)).toHaveText(name)
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript((diary) => {
    const key = 'nextpin.v1.demo'
    if (!localStorage.getItem(key))
      localStorage.setItem(key, JSON.stringify({ base: { revision: 1, diary }, pending: [] }))
  }, emptyDiary())
  await page.goto('/')
  await open(page)
})

test('Избранное и скрытые тренажёры хранятся отдельно для каждого зала после повторного открытия', async ({ page }) => {
  const tool = page.getByRole('checkbox', { name: 'В избранное · Жим от груди сидя' })
  await button(page, 'Переименовать зал').tap()
  await page.getByLabel('Название зала').fill('У дома')
  await button(page, 'Сохранить название').tap()
  await tool.tap()
  await expect(tool).toBeChecked()
  await stars(page).tap()
  await expect(page.locator('.equipment-row')).toHaveCount(1)
  await expect(station(page)).toBeVisible()
  await stars(page).tap()
  await button(page, 'Настроить зал').tap()
  await page.locator('#station-plate-press').tap()
  await button(page, 'Готово').tap()
  await expect(page.locator('#station-plate-press')).toHaveCount(0)
  await addGym(page)
  await expect(page.locator('#station-plate-press')).toBeVisible()
  await expect(tool).not.toBeChecked()
  await stars(page).tap()
  await expect(page.locator('.equipment-row')).toHaveCount(0)
  await expect(page.locator('.equipment-list')).toContainText('В избранном нет упражнений')
  await page.reload()
  await open(page)
  await expect(picker(page)).toHaveText('Центральный')
  await changeGym(page, 'У дома')
  await expect(page.locator('#station-plate-press')).toHaveCount(0)
  await stars(page).tap()
  await expect(page.locator('.equipment-row')).toHaveCount(1)
  await tool.tap()
  await expect(page.locator('.equipment-row')).toHaveCount(0)
  expect(await page.locator('.app-scroll').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
})

test('Миниатюра перекодируется в JPEG, остаётся в первом зале и удаляется по кнопке', async ({ page }) => {
  const camera = button(page, 'Фото · Жим от груди сидя')
  const input = photoPanel(page).locator('input[type=file]')
  const thumb = station(page).locator('img')
  await button(page, 'Настроить зал').tap()
  await camera.tap()
  await input.setInputFiles('public/chest.webp')
  const preview = photoPanel(page).getByRole('img')
  await expect(preview).toBeVisible()
  await expect(preview).toHaveAttribute('src', /^data:image\/jpeg;base64,/)
  await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  const { length, side } = await preview.evaluate((img: HTMLImageElement) => ({
    length: img.src.length,
    side: Math.max(img.naturalWidth, img.naturalHeight),
  }))
  expect(length).toBeLessThanOrEqual(50000)
  expect(side).toBeLessThanOrEqual(480)
  await button(page, 'Готово').tap()
  await expect(thumb).toBeVisible()
  await addGym(page)
  await expect(thumb).toHaveCount(0)
  await changeGym(page, 'Основной зал')
  await expect(thumb).toBeVisible()
  await button(page, 'Настроить зал').tap()
  await camera.tap()
  await button(page, 'Убрать фото').tap()
  await expect(preview).toHaveCount(0)
  await expect(thumb).toHaveCount(0)
})

test('Во время активной тренировки нельзя создать или сменить зал, после отмены переключатель доступен', async ({
  page,
}) => {
  await addGym(page)
  await station(page).tap()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Начать', exact: true }).tap()
  await expect(page.locator('h1')).toHaveText('Жим от груди сидя')
  await open(page)
  await expect(picker(page)).toHaveCount(0)
  await expect(button(page, 'Добавить зал')).toHaveCount(0)
  await expect(page.locator('.venue')).toContainText('Сменить зал можно после окончания тренировки.')
  await page.getByRole('tab', { name: 'Тренировка', exact: true }).tap()
  await button(page, 'Отменить тренировку').tap()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Убрать', exact: true }).tap()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await open(page)
  await changeGym(page, 'Основной зал')
  await expect(button(page, 'Добавить зал')).toBeVisible()
})

test('История подписывает зал, выбор графика не меняет место тренировки', async ({ page }) => {
  const diary = emptyDiary()
  diary.otherGyms = [{ id: 'second', name: 'Второй зал', hidden: [], setups: {} }]
  const stationId = 'chest-press'
  for (const [i, kg] of [40, 70].entries()) {
    const startedAt = Date.UTC(2026, 9, 2 + i, 12)
    diary.sessions.push({
      id: 'visit' + i,
      name: 'Верх',
      gymId: i ? 'second' : undefined,
      startedAt,
      endedAt: startedAt + 60_000,
      stationIds: [stationId],
      sets: [{ id: 'set' + i, stationId, bodyKg: 0, kg, reps: 8, effort: 'work', at: startedAt }],
    })
  }
  await page.evaluate(
    (d) => localStorage.setItem('nextpin.v1.demo', JSON.stringify({ base: { revision: 2, diary: d }, pending: [] })),
    diary,
  )
  await page.reload()
  await page.getByRole('tab', { name: 'Дневник', exact: true }).tap()
  await expect(page.locator('.np-log-name')).toContainText(['Второй зал', 'Основной зал'])
  await page.getByText('Сила', { exact: true }).tap()
  const filter = page.getByRole('combobox', { name: 'Зал для графика силы' })
  const record = page.locator('.np-records strong').first()
  await expect(filter).toHaveText('Основной зал')
  await expect(record).toHaveText('40 кг')
  await filter.tap()
  await page.getByRole('option', { name: 'Второй зал', exact: true }).tap()
  await expect(record).toHaveText('70 кг')
  await expect(page.locator('.np-plateau')).toContainText('1 из 4')
  await open(page)
  await expect(picker(page)).toHaveText('Основной зал')
})
