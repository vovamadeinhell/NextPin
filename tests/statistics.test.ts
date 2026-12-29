import { describe, expect, it } from 'vitest'
import { catalog } from '../src/domain/catalog'
import { exerciseStats, monthStart, visitCalendar, weeklyMuscleLoad } from '../src/domain/statistics'
import type { Session, WorkoutSet } from '../src/model'

const equipment = new Map(catalog.map((station) => [station.id, station]))
const chest = equipment.get('chest-press')!
const day = (n: number) => new Date(2024, 1, n, 12).getTime()
function session(n: number, ...sets: Partial<WorkoutSet>[]): Session {
  const startedAt = day(n)
  return {
    id: 's' + n,
    name: 'Тренировка',
    stationIds: [chest.id],
    startedAt,
    endedAt: startedAt + 120000,
    sets: sets.map((set, index) => ({
      id: 'set-' + n + '-' + index,
      stationId: chest.id,
      kg: 60,
      reps: 10,
      bodyKg: 80,
      at: startedAt + index * 1000,
      effort: 'work',
      ...set,
    })),
  }
}

describe('Дневник · календарь', () => {
  it('группирует по местной дате начала, сохраняет несколько визитов в день и пропускает пустые и активные', () => {
    const { offset, days } = visitCalendar(
      [
        session(0, {}),
        session(1, {}),
        session(2),
        session(29, {}),
        session(29, { warmup: true }),
        { ...session(3, {}), endedAt: undefined },
        session(30, {}),
      ],
      day(1),
    )
    expect(offset).toBe(3)
    expect(days).toHaveLength(29)
    expect(days.filter(({ visits }) => visits)).toEqual([
      { at: new Date(2024, 1, 1).getTime(), visits: 1 },
      { at: new Date(2024, 1, 29).getTime(), visits: 2 },
    ])
  })
  it('корректно переходит через границу года', () => {
    expect(monthStart(new Date(2024, 11, 31).getTime(), 1)).toBe(new Date(2025, 0, 1).getTime())
    expect(monthStart(new Date(2025, 0, 31).getTime(), -1)).toBe(new Date(2024, 11, 1).getTime())
  })
})

describe('Дневник · рекорды и сравнение', () => {
  it('выбирает реальные лучшие подходы по нагрузке и e1RM и сравнивает только то же упражнение', () => {
    const rows = [
      session(9, { kg: 65, reps: 1 }, { kg: 65, reps: 2 }, { kg: 60, reps: 9 }),
      session(4, { kg: 60, reps: 10 }),
      session(7, { stationId: 'pulldown', kg: 110 }),
      session(8, { kg: 85, warmup: true }),
      session(10, { kg: 100, effort: 'pain' }),
      { ...session(12, { kg: 105 }), endedAt: undefined },
    ]
    const stats = exerciseStats(rows, chest)
    expect(stats.points).toHaveLength(2)
    expect(stats.records?.weight).toMatchObject({ at: day(9), value: 65, reps: 2 })
    expect(stats.records?.rm).toMatchObject({ at: day(4), value: 80, loadKg: 60, reps: 10 })
    expect(stats.previous?.weight.at).toBe(day(4))
    expect(stats.delta).toEqual({ weight: 5, rm: -2 })
    expect(rows[0].startedAt).toBe(day(9))
  })
  it('различает исходную, равную и сниженную нагрузку', () => {
    const initial = session(1, {})
    expect(exerciseStats([], chest).records).toBeUndefined()
    expect(exerciseStats([initial], chest).delta).toBeUndefined()
    expect(exerciseStats([initial, session(2, {})], chest).delta).toEqual({ weight: 0, rm: 0 })
    expect(exerciseStats([initial, session(2, { kg: 57.5 })], chest).delta).toEqual({ weight: -2.5, rm: -3.33 })
  })
  it('считает пару гантелей и вес тела на момент выполнения с учётом противовеса', () => {
    const rows = [
      session(1, { stationId: 'db-press', kg: 18 }, { stationId: 'assisted', kg: 20, bodyKg: 75 }),
      session(2, { stationId: 'assisted', kg: 25, bodyKg: 82 }),
    ]
    expect(exerciseStats(rows, equipment.get('db-press')!).records?.weight.value).toBe(36)
    const assisted = exerciseStats(rows, equipment.get('assisted')!)
    expect(assisted.records?.weight.value).toBe(57)
    expect(assisted.delta?.weight).toBe(2)
  })
})

describe('Дневник · проверка застоя', () => {
  const flat = [1, 8, 15, 22].map((n) => session(n, {}))
  it('оценивает последние четыре разных тренировочных дня и допускает небольшие колебания без роста', () => {
    expect(exerciseStats([session(-1, { kg: 30 }), ...flat], chest).plateau.status).toBe('plateau')
    expect(exerciseStats([...flat, session(29, { reps: 11 })], chest).plateau.status).toBe('changing')
    expect(exerciseStats([...flat, session(29, { kg: 55 })], chest).plateau.status).toBe('changing')
  })
  it('не срабатывает при слишком короткой и растянутой серии или после дискомфорта', () => {
    for (const days of [
      [1, 3, 5, 7],
      [1, 8, 8, 15],
      [1, 8, 15, 45],
    ]) {
      expect(
        exerciseStats(
          days.map((n) => session(n, {})),
          chest,
        ).plateau.status,
      ).toBe('insufficient')
    }
    expect(exerciseStats([...flat, session(23, { effort: 'pain', warmup: true })], chest).plateau).toMatchObject({
      status: 'insufficient',
      count: 0,
    })
  })
})

describe('Дневник · объём по неделям', () => {
  it('неделя начинается в понедельник, вторичная нагрузка считается с коэффициентом 0,5', () => {
    const weeks = weeklyMuscleLoad(
      [
        session(-31, {}),
        session(4, {}),
        session(5, {}, { warmup: true }, { effort: 'pain' }),
        session(6, {}),
        { ...session(5, {}), endedAt: undefined },
      ],
      equipment,
      day(5) + 60000,
    )
    expect(weeks).toHaveLength(6)
    expect(weeks[5].at).toBe(new Date(2024, 1, 5).getTime())
    expect(weeks.map(({ sets }) => sets.get('chest') ?? 0)).toEqual([0, 0, 0, 0, 1, 2])
    expect(weeks[5].sets.get('triceps')).toBe(1)
    expect(weeks[4].sets.get('frontDelt')).toBe(0.5)
  })
})
