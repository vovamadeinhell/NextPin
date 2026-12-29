import { expect, it, vi, afterEach } from 'vitest'
import { seed } from '../src/domain/seed.ts'
import { apply, active, emptyDiary, validateDiary } from '../src/state.ts'
import { coachPlan, defaultCoach } from '../src/domain/coach.ts'
import { encode, decode } from '../src/backup.ts'
import { assistant, questionSchema } from '../server/assistant.ts'
import { providerConfig } from '../server/config.ts'
import { Journal } from '../server/store.ts'
const provider = providerConfig({ CLOUDRU_API_KEY: 'test' })!
const diary = { ...seed(), aiConsent: true, coach: { ...defaultCoach, days: 2 as const, avoid: ['pulldown'] } }
diary.sessions = diary.sessions.filter((s) => s.endedAt)
const plans = coachPlan(diary, diary.coach, Date.now())
const stored = apply(diary, { type: 'savePlan', programs: plans, profile: diary.coach })
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('применяет план одной операцией, не перезаписывает программы и сохраняет профиль в копии', () => {
  expect(stored.programs).toHaveLength(2)
  expect(active(stored)).toBeUndefined()
  expect(decode(encode(stored, 'csv'))).toEqual(stored)
  expect(() => apply(stored, { type: 'savePlan', programs: plans, profile: diary.coach })).toThrow()
  expect(() =>
    apply(diary, {
      type: 'savePlan',
      programs: [{ ...plans[0], exercises: [{ ...plans[0].exercises[0], stationId: 'pulldown' }] }],
      profile: diary.coach,
    }),
  ).toThrow()
  expect(() => validateDiary({ ...stored, coach: { ...diary.coach, days: 5 } })).toThrow()
})
it('фиксирует облегчённый режим при старте и завершает его по сроку, в том числе для чата', () => {
  const on = apply(stored, { type: 'deload', until: Date.now() + 500 })
  const fresh = apply(on, { type: 'startProgram', programId: plans[0].id, sessionId: 'next', at: Date.now() })
  expect(active(fresh)?.deload).toBe(true)
  expect(active(apply(fresh, { type: 'deload', until: 0 }))?.deload).toBe(true)
  const first = {
    type: 'log',
    sessionId: 'new-chat',
    set: { id: 'new-set', stationId: 'pulldown', kg: 50, reps: 10, at: Date.now(), bodyKg: 0, effort: 'work' },
  } as const
  expect(active(apply(on, first))?.deload).toBe(true)
  expect(active(apply(on, { ...first, set: { ...first.set, at: on.deloadUntil! } }))?.deload).toBeFalsy()
})
it.each([{ coach: 'week' }, { coach: 'plan' }, { coach: 'prepare', programId: plans[0].id }] as const)(
  'для $coach обе модели выбирают только из проверенных вариантов без мутаций',
  async (task) => {
    const db = new Journal(':memory:')
    try {
      const local = vi.fn(async () => 'A')
      const cloud = vi.fn(async (_url: string, options: RequestInit) => {
        const payload = JSON.parse(String(options.body))
        const context = JSON.parse(payload.messages[1].content)
        expect(context.sessions.length).toBeLessThanOrEqual(10)
        expect(context.choices[0].key).toBe('A')
        expect(context.summary.goal).toBe('Общая форма')
        expect(payload.messages[1].content).not.toMatch(
          /photos|data:image|setups|avoid|private-name|measurements|aiConsent/,
        )
        const msg = { answer: 'A', sourceSessionIds: [context.sessions[0].sessionId] }
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(msg) } }] })
      })
      vi.stubGlobal('fetch', cloud)
      const ask = assistant(provider, db, local)
      const d = { ...stored, gym: { id: 'home', name: 'private-name' } }
      const before = structuredClone(d)
      const a = await ask(25, d, task)
      const b = await ask(25, { ...d, aiModel: 'qwen' }, task)
      expect(a.answer).toBe(b.answer)
      expect(b.provider).toBe('qwen')
      expect(cloud).toHaveBeenCalledTimes(1)
      expect(local).toHaveBeenCalledTimes(1)
      expect(a.plan).toEqual(task.coach === 'plan' ? plans : undefined)
      expect(d).toEqual(before)
    } finally {
      db.close()
    }
  },
)
it('отказывается от подставных программ, неизвестных ссылок, отозванного согласия и неподтверждённого ответа', async () => {
  const db = new Journal(':memory:')
  try {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const model = vi.fn(async () => 'garbage')
    const remote = vi.fn(async () =>
      Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify({ answer: 'Z', sourceSessionIds: ['demo-27'] }) },
          },
        ],
      }),
    )
    vi.stubGlobal('fetch', remote)
    const ask = assistant(provider, db, model)
    expect(questionSchema.safeParse({ coach: 'plan', plan: plans }).success).toBe(false)
    await expect(ask(8, emptyDiary(), { coach: 'plan' })).rejects.toMatchObject({ status: 403 })
    await expect(ask(8, stored, { coach: 'prepare', programId: 'missing' })).rejects.toMatchObject({ status: 422 })
    expect(remote).not.toHaveBeenCalled()
    await expect(ask(8, stored, { coach: 'plan' })).rejects.toMatchObject({ code: 'invalid' })
    await expect(ask(8, stored, { coach: 'plan', localOnly: true })).rejects.toMatchObject({ code: 'localInvalid' })
    expect(remote).toHaveBeenCalledTimes(1)
  } finally {
    db.close()
  }
})
