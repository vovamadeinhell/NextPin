import { expect, test } from '@playwright/test'

test('Зал · прямое название и сленг открывают одну станцию, обратная бабочка остаётся отдельной', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByRole('tab', { name: 'Зал' }).click()
  const search = page.getByRole('combobox', { name: 'Поиск по залу' })
  const options = page.locator('.search-area').getByRole('option')
  await search.fill('обратная бабочка')
  await expect(options.first()).toContainText('Обратная бабочка')
  await search.fill('кроссовер')
  await expect(options.first()).toContainText('Сведение рук в двойном кроссовере')
  for (const alias of ['ПЕК-ДЕК', 'пек дек', 'пек‑дек', 'сведение рук перед собой']) {
    await search.fill(alias)
    await expect(options.first()).toContainText('Сведение рук в бабочке')
  }
  await search.fill('бабочк')
  await search.pressSequentially('а')
  await expect(options.nth(1)).toContainText('Обратная бабочка')
  await search.press('ArrowRight')
  await expect(options.first()).toContainText('Сведение рук в бабочке')
  await search.press('Enter')
  await expect(page.locator('h1')).toHaveText('Сведение рук в бабочке')
})

test('Зал · точное совпадение важнее похожего названия, Enter открывает нужный вариант', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByRole('tab', { name: 'Зал' }).click()
  const search = page.getByRole('combobox', { name: 'Поиск по залу' })
  const first = page.locator('.search-area').getByRole('option').first()
  for (const [query, name] of [
    ['БРУСЬЯ', 'Отжимания на брусьях'],
    ['брусья в гравитроне', 'Брусья с противовесом'],
    ['подтягивания', 'Подтягивания на турнике'],
    ['отжимания', 'Отжимания от пола'],
    ['тэ-гриф', 'Тяга Т-грифа с упором в грудь'],
    ['тяга T‑грифа', 'Тяга Т-грифа с упором в грудь'],
    ['bench press', 'Жим штанги лёжа в раме'],
    ['жим штанги лежа', 'Жим штанги лёжа в раме'],
  ]) {
    await search.fill(query)
    await expect(first).toContainText(name)
  }
  await search.press('ArrowRight')
  await expect(search).toHaveValue('Жим штанги лёжа в раме')
  await search.clear()
  await search.pressSequentially('брусья')
  await expect(first).toContainText('Отжимания на брусьях')
  await search.press('Enter')
  await expect(page.locator('h1')).toHaveText('Отжимания на брусьях')
})

test('Выбор шаблона · поиск по синонимам различает собственный вес и противовес', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('tab', { name: 'Зал' }).click()
  await page.getByRole('button', { name: 'Свой тренажёр' }).click()
  const picker = page.getByRole('combobox', { name: 'Движение и механизм' })
  const search = page.getByRole('searchbox', { name: 'Найти тренажёр' })
  for (const [query, expected] of [
    ['гравитрон', 'Подтягивания с противовесом'],
    ['подтягивания', 'Подтягивания на турнике'],
    ['ТЭ ГРИФ', 'Тяга Т-грифа с упором в грудь'],
    ['жим   лёжа', 'Жим штанги лёжа в раме'],
  ]) {
    await picker.click()
    await search.fill(query)
    await expect(page.getByRole('option').first()).toHaveText(expected)
    await search.press('Enter')
    await expect(picker).toHaveText(expected)
  }
})
