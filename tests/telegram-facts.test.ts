import { expect, it, vi } from 'vitest'
import { assistant } from '../server/assistant.ts'
import { providerConfig } from '../server/config.ts'
import { Journal } from '../server/store.ts'
import { pollTelegram } from '../server/telegram.ts'
import type { AiModel, Session } from '../src/model.ts'
import { emptyDiary } from '../src/state.ts'

const at = Date.UTC(2026, 11, 29, 9)
const legs: Session = {
  id: 'legs',
  name: 'Низ тела',
  startedAt: at,
  endedAt: at + 300000,
  stationIds: ['leg-press'],
  sets: [
    { id: 'a', stationId: 'leg-press', kg: 180, reps: 12, effort: 'easy', bodyKg: 80, at: at + 10000 },
    { id: 'b', stationId: 'leg-press', kg: 182.5, reps: 10, effort: 'work', bodyKg: 80, at: at + 200000 },
  ],
}
const lastSet = 'Какой вес и повторы последнего подхода жима ногами?'

async function askBot(text: string, aiModel: AiModel, sessions: Session[]) {
  const db = new Journal(':memory:', () => ({ ...emptyDiary(), aiConsent: true, aiModel, sessions }))
  const local = vi.fn(async () => JSON.stringify(['A', 'итог', 'цель']))
  const ask = assistant(providerConfig({ CLOUDRU_API_KEY: 'fake', GIGACHAT_DAILY_LIMIT: '2' }), db, local)
  const user = 17
  const message = { chat: { id: user, type: 'private' }, from: { id: user, is_bot: false }, text: '/ai ' + text }
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), 1500)
  const replies: string[] = []
  const cloud = vi.fn(async () => new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (!url.startsWith('https://api.telegram.org/')) return cloud()
    const body = JSON.parse(String(init.body))
    if (url.endsWith('/getUpdates')) {
      if (!body.offset) return Response.json({ ok: true, result: [{ update_id: 1, message }] })
      if (!stop.signal.aborted)
        await new Promise((resolve) => stop.signal.addEventListener('abort', resolve, { once: true }))
      return Response.json({ ok: true, result: [] })
    }
    if (url.endsWith('/sendMessage')) {
      replies.push(body.text)
      stop.abort()
    }
    return Response.json({ ok: true, result: true })
  })
  try {
    await pollTelegram(db, { token: '123:fake', url: 'https://example.invalid/' }, ask, stop.signal)
    expect(replies).toHaveLength(1)
    expect(replies[0]).toContain('Ответ от NextPin')
    expect(replies[0]).toContain('29.12.2026')
    expect(local).not.toHaveBeenCalled()
    expect(cloud).not.toHaveBeenCalled()
    expect(ask.quota(user)).toBe(2)
    return replies[0]
  } finally {
    clearTimeout(timer)
    vi.unstubAllGlobals()
    db.close()
  }
}

it.each(['qwen', 'auto', 'gigachat'] as const)('/ai · %s считает подходы без вызова модели', async (mode) => {
  const answer = await askBot('Сколько подходов в последней тренировке?', mode, [legs])
  expect(answer).toContain('2 рабочих подхода')
  expect(answer.replace(/\s/g, '')).toContain('3985кг')
})

it('/ai · при выбранной Qwen возвращает последний подход упражнения и повторы из дневника', async () => {
  const answer = await askBot(lastSet, 'qwen', [legs])
  expect(answer).toContain('182,5 кг × 10')
  expect(answer).not.toContain('180 кг × 12')
  expect(answer).toContain('Всего рабочих повторов — 22')
})

it('/ai · сообщает об отсутствии приседаний в последней тренировке без упоминания тренажёра', async () => {
  const answer = await askBot('Сколько рабочих подходов приседаний было в последней тренировке?', 'qwen', [legs])
  expect(answer).toContain('В этой тренировке нет подходов по указанному упражнению.')
  expect(answer).not.toMatch(/тренаж[её]р|жим ногами|2 рабочих подхода/iu)
})

it('/ai · указывает источник последнего подхода упражнения, даже если после него была другая тренировка', async () => {
  const earlier = at - 86400000
  const previousLegs: Session = {
    ...legs,
    id: 'previous',
    startedAt: earlier,
    endedAt: earlier + 300000,
    sets: [{ ...legs.sets[0], id: 'previous-set', kg: 155, at: earlier + 10000 }],
  }
  const later = at + 86400000
  const upper: Session = {
    id: 'upper',
    name: 'Верх тела',
    startedAt: later,
    endedAt: later + 300000,
    stationIds: ['shoulder-press'],
    sets: [{ id: 'c', stationId: 'shoulder-press', kg: 25, reps: 8, effort: 'work', bodyKg: 80, at: later + 10000 }],
  }
  const answer = await askBot(lastSet, 'qwen', [previousLegs, legs, upper])
  expect(answer).toContain('182,5 кг × 10')
  expect(answer).not.toMatch(/155 кг|25 кг × 8|(?:28|30)\.12\.2026/)
})
