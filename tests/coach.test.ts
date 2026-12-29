import { expect, it } from 'vitest'
import { trainerContext } from '../server/trainer.ts'
import { coachPlan, defaultCoach, weeklyReport } from '../src/domain/coach.ts'
import { catalog } from '../src/domain/catalog.ts'
import { seed } from '../src/domain/seed.ts'
import { programSchema, type Diary, type Session, type WorkoutSet } from '../src/model.ts'
import { emptyDiary } from '../src/state.ts'

const now = Date.UTC(2026, 11, 28)
const day = 86_400_000

function visit(age: number, ...sets: Partial<WorkoutSet>[]): Session {
  const endedAt = now - age * day
  const startedAt = endedAt - 3600_000
  return {
    id: 'visit-' + age,
    name: 'Верх',
    endedAt,
    startedAt,
    stationIds: ['chest-press'],
    sets: sets.map((set, index) => ({
      id: 'set-' + age + '-' + index,
      at: startedAt + index * 60_000,
      stationId: 'chest-press',
      kg: 30,
      reps: 10,
      effort: 'work',
      bodyKg: 0,
      ...set,
    })),
  }
}

function gym(...available: string[]): Diary {
  return { ...emptyDiary(), hidden: catalog.filter((station) => !available.includes(station.id)).map((s) => s.id) }
}

it('подбирает воспроизводимые редактируемые дни по цели и времени без изменения дневника', () => {
  const diary = seed(now)
  const original = structuredClone(diary)
  for (const days of [1, 2, 3, 4] as const)
    for (const goal of ['growth', 'strength', 'fitness'] as const) {
      const profile = { ...defaultCoach, days, goal, minutes: 30 as const }
      const short = coachPlan(diary, profile, now)
      const long = coachPlan(diary, { ...profile, minutes: 90 }, now)
      expect(short).toEqual(coachPlan(diary, profile, now))
      expect(new Set(short.map((p) => p.id)).size).toBe(days)
      for (const [index, program] of short.entries()) {
        expect(programSchema.parse(program)).toEqual(program)
        expect(long[index].exercises.length).toBeGreaterThan(program.exercises.length)
        expect(program.exercises[0].minReps).toBe({ growth: 8, strength: 5, fitness: 10 }[goal])
        expect(
          program.exercises.reduce((sec, ex) => sec + 60 + ex.sets * 45 + (ex.sets - 1) * ex.rest, 300),
        ).toBeLessThanOrEqual(1800)
      }
    }
  expect(diary).toEqual(original)
})

it('учитывает фокус, избранные, исключения, свой зал и доступность веса тела', () => {
  const profile = { ...defaultCoach, days: 1 as const, focus: 'lats' as const, avoid: ['pulldown'] }
  const diary = gym('pulldown', 'assisted', 'plate-pull', 'crunch')
  diary.favorites = ['assisted']
  expect(coachPlan(diary, profile, now)[0].exercises.map((s) => s.stationId)).toEqual(['plate-pull', 'crunch'])
  diary.measurements = [{ at: now, bodyKg: 80 }]
  expect(coachPlan(diary, profile, now)[0].exercises[0].stationId).toBe('assisted')
  expect(coachPlan(gym('assisted'), profile, now)).toEqual([])
  expect(coachPlan(gym('pulldown'), profile, now)).toEqual([])
  const minimal = gym()
  minimal.custom = [{ ...catalog[0], templateId: catalog[0].id, id: 'custom-station' }]
  const days = coachPlan(minimal, defaultCoach, now)
  expect(days).toHaveLength(defaultCoach.days)
  for (const program of days) expect(program.exercises.map((s) => s.stationId)).toEqual(['custom-station'])
})

it('исключает дискомфорт даже на разминке до более поздней завершённой работы', () => {
  const diary = gym('chest-press')
  const plan = () => coachPlan(diary, defaultCoach, now)
  diary.sessions = [visit(3, { warmup: true, effort: 'pain' }, {})]
  expect(plan()).toEqual([])
  diary.sessions.push(visit(2, { warmup: true }), { ...visit(1, {}), endedAt: undefined })
  expect(plan()).toEqual([])
  diary.sessions[2].endedAt = now
  expect(plan()).toHaveLength(defaultCoach.days)
})

it('сравнивает непересекающиеся семь дней по окончанию сессий и фактической нагрузке', () => {
  const diary = emptyDiary()
  diary.sessions = [
    visit(14, {}),
    visit(12, {}),
    visit(7, { kg: 25 }),
    visit(5, { warmup: true }),
    visit(4),
    visit(1, { stationId: 'db-press', kg: 10 }, { stationId: 'assisted', kg: 20, bodyKg: 70 }, { warmup: true }),
    visit(0, { kg: 7.5, effort: 'pain' }),
    visit(-1, {}),
    { ...visit(2, {}), endedAt: undefined },
  ]
  const { current, previous, most, least, summary } = weeklyReport(diary, now)
  expect(previous).toMatchObject({ sessions: 2, sets: 2, tonnage: 550, sessionIds: ['visit-7', 'visit-12'] })
  expect(current).toMatchObject({
    sessions: 2,
    sets: 3,
    tonnage: 775,
    sessionIds: ['visit-0', 'visit-1'],
    muscles: { chest: 2, triceps: 1, biceps: 0.5 },
  })
  expect(most).toEqual(['chest'])
  expect(least.every((m) => current.muscles[m] === 0)).toBe(true)
  expect(summary).toContain('2 → 3')
})
it('не сравнивает объём, если у периода нет подтверждённых подходов', () => {
  const diary = emptyDiary()
  expect(weeklyReport(diary, now)).toMatchObject({ most: [], least: [] })
  diary.sessions.push(visit(1, {}))
  expect(weeklyReport(diary, now).summary).toContain('нет рабочих подходов для сравнения')
})

it.each([10, 12])(
  'считает обе недели целиком при %i недавних тренировках и ограничивает только выборку модели',
  (count) => {
    const diary = emptyDiary()
    const recent = Array.from({ length: count }, (_, index) => visit(index / 2, {}))
    diary.sessions = [visit(14, {}), visit(8, {}), ...recent.toReversed(), visit(0.1, { warmup: true })]
    const context = trainerContext(diary, { coach: 'week' }, now)!
    expect(context.summary.week).toEqual([1, count])
    expect(context.sessions.map((s) => s.id)).toEqual(recent.slice(0, 10).map((s) => s.id))
    expect(context.labels.some((row) => row.idea.includes('нужна ещё одна неделя'))).toBe(false)
    expect(context.labels.some((row) => row.idea.includes('Сравните повторы'))).toBe(true)
  },
)
