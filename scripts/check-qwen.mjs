// Pipe this file into the production container as documented in docs/BOTHOST.md.
import assert from 'node:assert/strict'
import { assistant } from './server/assistant.ts'
import { qwenConfig } from './server/local-model.ts'
import { localReview } from './server/qwen.ts'
import { emptyDiary } from './src/state.ts'

const model = qwenConfig(process.env)
assert.ok(model, 'Qwen is not available in the image')
const at = Date.UTC(2026, 11, 29, 8)
const session = {
  id: 'selected',
  name: 'Верх тела',
  startedAt: at,
  endedAt: at + 600000,
  stationIds: ['shoulder-press'],
  sets: [{ id: 'lift', stationId: 'shoulder-press', kg: 25, reps: 10, at: at + 100000, effort: 'work', bodyKg: 80 }],
}
const diary = { ...emptyDiary(), sessions: [session], aiConsent: true, aiModel: 'qwen' }
let calls = 0
const ask = assistant(
  { baseUrl: 'https://example.invalid', key: 'fake', model: 'fake' },
  undefined,
  (prompt, grammar) => {
    calls++
    return model(prompt, grammar)
  },
)
const query = { sessionId: session.id, focus: 'summary', localOnly: true }
const volume = 'Сколько подходов и какой общий объём в этой тренировке?'
const weight = 'Какой вес и сколько повторов в единственном рабочем подходе?'
for (const text of [volume, weight]) {
  const result = await ask(1, diary, { ...query, text })
  assert.deepEqual(result.sourceSessionIds, [session.id])
  assert.equal(result.provider, 'nextpin')
  assert.match(result.answer, text === volume ? /1 рабочий подход.*250 кг/s : /25 кг × 10/)
  assert.equal(calls, 0)
  console.log(result.answer)
}
// Telegram /ai passes plain text without a selected session.
for (const text of [
  'Сколько подходов в последней тренировке?',
  'Какой вес и повторы последнего подхода жима от плеч?',
]) {
  const result = await ask(1, diary, text)
  assert.equal(result.provider, 'nextpin')
  assert.deepEqual(result.sourceSessionIds, [session.id])
  assert.match(result.answer, /1 рабочий подход.*250 кг/s)
  assert.match(result.answer, /25 кг × 10/)
  assert.equal(calls, 0)
}
console.log('OK · /ai diary facts without inference')
const summary = await ask(1, diary, query)
assert.equal(summary.provider, 'qwen')
assert.equal(calls, 1)
console.log('OK · Qwen summary')

const chest = (id, startedAt, rows) => ({
  id,
  name: 'Верх тела',
  startedAt,
  endedAt: startedAt + 600000,
  stationIds: [...new Set(rows.map(([stationId]) => stationId))],
  sets: rows.map(([stationId, kg, reps], i) => ({
    id: id + '-' + i,
    stationId,
    kg,
    reps,
    at: startedAt + (i + 1) * 60000,
    effort: 'work',
    bodyKg: 80,
  })),
})
const previous = chest('earlier', at - 86400000, [['chest-press', 22.5, 11]])
const current = chest('current', at, [
  ['db-press', 14, 10],
  ['db-press', 16, 8],
  ['db-press', 16, 9],
  ['chest-press', 25, 10],
  ['chest-press', 30, 8],
])
const progress = await ask(
  1,
  { ...diary, sessions: [previous, current] },
  {
    ...query,
    sessionId: current.id,
    focus: 'progress',
  },
)
assert.equal(progress.provider, 'qwen')
assert.deepEqual(progress.sourceSessionIds, [current.id, previous.id])
assert.match(progress.answer, /Жим от груди сидя.*22,5 кг × 11 → 30 кг × 8.*Нагрузка \+7,5 кг · Повторы −3/s)
assert.equal(calls, 2)
console.log('OK · Qwen progress\n' + progress.answer)

// Exercise the original failing prompt directly, bypassing the facts shortcut.
// In b12359 a partial batch ended at a chat delimiter and stdout was empty.
const direct = await localReview(diary, { ...query, text: weight }, model)
assert.equal(direct.provider, 'qwen')
assert.deepEqual(direct.sourceSessionIds, [session.id])
console.log('OK · Qwen prompt boundary')
