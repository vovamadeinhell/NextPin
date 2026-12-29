import { once } from 'node:events'
import { expect, test } from '@playwright/test'
import { assistant } from '../server/assistant.ts'
import { createHttpServer } from '../server/http.ts'
import { Journal } from '../server/store.ts'
import type { Program } from '../src/model.ts'
import { active } from '../src/state.ts'

test('Личная программа из чата открывается в Mini App с тем же порядком, целями и таймером', async ({
  page,
  request,
}) => {
  const journal = new Journal(':memory:')
  const server = createHttpServer(journal, { mode: 'simulator' }, assistant())
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected a local TCP port')
    const url = 'http://127.0.0.1:' + address.port
    const blocked: string[] = []
    await page.route('**/*', (route) => {
      const target = new URL(route.request().url())
      if (target.origin === url && target.pathname !== '/api/ai') return route.continue()
      blocked.push(target.href)
      return route.abort()
    })
    const program: Program = {
      id: 'upper-body',
      name: 'Спина и грудь',
      exercises: [
        { stationId: 'pulldown', sets: 2, minReps: 4, maxReps: 6, rest: 285 },
        { stationId: 'chest-press', sets: 4, minReps: 15, maxReps: 15, rest: 45 },
      ],
    }
    const state = await request.get(url + '/api/state')
    await expect(state).toBeOK()
    const { revision } = await state.json()
    const saved = await request.post(url + '/api/operation', {
      headers: { 'X-NextPin': '1' },
      data: { revision, operationId: 'save-plan', action: { type: 'saveProgram', program } },
    })
    await expect(saved).toBeOK()
    await page.goto(url)
    const chat = page.locator('#sim-chat')
    const tap = (name: string) => chat.getByRole('button', { name, exact: true }).click()
    const app = page.locator('#mini-app')
    await tap('Мои программы')
    await tap(program.name)
    await expect(chat.locator('.chat-message')).toContainText('4–6 повт.')
    expect(journal.read(1).diary.sessions).toHaveLength(0)
    await tap('Начать тренировку')
    await expect(app.locator('h1')).toHaveText('Тяга верхнего блока')
    await expect(app.getByRole('heading', { name: program.name })).toBeVisible()
    await expect(app.locator('.set-title h2')).toHaveText('Подход 1 из 2')
    await expect(app.locator('.plan-name')).toContainText(['Тяга верхнего блока', 'Жим от груди сидя'])
    await expect(app.locator('.plan-name small')).toHaveText(['4–6 повт. · Отдых 285 с', '15 повт. · Отдых 45 с'])
    await expect(app.locator('.plan-count')).toHaveText(['0/2', '0/4'])
    await expect(app.locator('.history-line')).toHaveCount(0)
    expect(active(journal.read(1).diary)?.sets).toEqual([])

    await tap('+1')
    await tap('Записать')
    await expect(app.locator('.history-line')).toContainText('45 кг × 6')
    await expect(app.locator('.plan-count')).toHaveText(['1/2', '0/4'])
    await expect(app.locator('.set-title h2')).toHaveText('Подход 2 из 2')
    await expect(page.getByRole('timer')).toHaveText(/^4:\d\d$/)
    expect(active(journal.read(1).diary)?.sets).toMatchObject([{ stationId: 'pulldown', kg: 45, reps: 6 }])
    expect(blocked).toEqual([])
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    journal.close()
  }
})
