import { expect, it } from 'vitest'
import { activity, monthId } from '../src/domain/activity.ts'
import { apply, emptyDiary } from '../src/state.ts'
import { decode, encode } from '../src/backup.ts'
import type { Session } from '../src/model.ts'

function visit(at: number): Session {
  const stationId = 'db-press'
  return {
    id: 's' + at,
    name: 'Зал',
    stationIds: [stationId],
    startedAt: at,
    endedAt: at + 50000,
    sets: [
      { id: 'warm' + at, stationId, at: at + 10000, kg: 10, bodyKg: 0, reps: 8, effort: 'easy', warmup: true },
      { id: 'w' + at, stationId, at: at + 20000, kg: 14, bodyKg: 0, reps: 10, effort: 'work' },
    ],
  }
}
const jan = (day: number) => new Date(2026, 0, day, 12).getTime()
it('сохраняет цель по локальному месяцу и сбрасывает только выбранный месяц', () => {
  expect(monthId(jan(0))).toBe('2025-12')
  expect(monthId(new Date(2026, 0, 1, 0, 1).getTime())).toBe('2026-01')
  const old = apply(emptyDiary(), { type: 'monthGoal', month: '2025-12', value: 12 })
  const next = apply(old, { type: 'monthGoal', month: '2026-01', value: 100 })
  for (const format of ['json', 'csv'] as const) expect(decode(encode(next, format))).toEqual(next)
  expect(apply(next, { type: 'monthGoal', month: '2026-01', value: 0 })).toEqual(old)
  expect(() => apply(next, { type: 'monthGoal', month: '2026-00', value: 9 })).toThrow()
  expect(() => apply(next, { type: 'monthGoal', month: '2026-01', value: 101 })).toThrow()
})
it('сопоставляет полные месяцы или одинаковое число истекших календарных дней', () => {
  const diary = {
    ...emptyDiary(),
    sessions: [visit(jan(-26)), visit(jan(-19)), visit(jan(5)), visit(jan(7)), visit(jan(16))],
  }
  const partial = activity(diary, jan(1), jan(10), 'month')
  expect(partial.current).toMatchObject({ sessions: 2, sets: 2, tonnage: 560 })
  expect(partial.previous).toMatchObject({ sessions: 1, sets: 1, tonnage: 280 })
  const full = activity(diary, jan(1), jan(40), 'month')
  expect(full.previous.until).toBe(new Date(2026, 0, 1).getTime())
  expect(full.previous.sessions).toBe(2)
  expect(full.current.sessions).toBe(3)
  expect(full.earned).toBe(5)
  expect(full.next).toBe(10)
})
it('обрабатывает високосный февраль и неполный март длиннее февраля', () => {
  const now = new Date(2024, 2, 30, 12).getTime()
  const diary = {
    ...emptyDiary(),
    sessions: [visit(new Date(2024, 1, 29, 12).getTime()), visit(new Date(2024, 2, 1, 12).getTime())],
  }
  const comparison = activity(diary, now, now, 'month')
  expect(comparison.previous.until).toBe(comparison.current.from)
  expect([comparison.previous.sessions, comparison.current.sessions]).toEqual([1, 1])
})
it('считает семь дней по местным датам и сохраняет серию до конца недели', () => {
  const diary = {
    ...emptyDiary(),
    sessions: [
      visit(jan(13)),
      visit(jan(-1)),
      visit(jan(5)),
      visit(jan(14)),
      visit(jan(7)),
      { ...visit(jan(20)), endedAt: undefined },
      { ...visit(jan(22)), sets: [] },
    ],
  }
  const result = activity(diary, jan(1), jan(19), 'week')
  expect(result).toMatchObject({ streak: 3, longest: 3, earned: 5, total: 5 })
  expect(result.current.sessions).toBe(2)
  expect(result.previous.sessions).toBe(1)
  expect(activity(diary, jan(1), jan(26), 'week')).toMatchObject({ streak: 0, longest: 3 })
  expect(activity(emptyDiary(), jan(1), jan(26), 'week')).toMatchObject({
    streak: 0,
    longest: 0,
    earned: undefined,
    next: 1,
  })
})
