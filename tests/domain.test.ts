import { describe, expect, it } from 'vitest'
import {
  advise,
  catalog,
  e1rm,
  floorLoad,
  load,
  muscleVolume,
  platesPerSide,
  programs,
  quickParse,
  resistanceScale,
  seed,
  setupFields,
  substitutes,
  validEquipment,
  weights,
} from '../src/domain/index.ts'
import { stationSchema } from '../src/model.ts'
import type { Diary, Effort, Station, WorkoutSet } from '../src/model.ts'
import { emptyDiary, validateDiary } from '../src/state.ts'

const station = (id: string) => catalog.find((item) => item.id === id)!
const press = station('chest-press')
const assisted = station('assisted')
const barbell = station('bench-press')
const db = station('db-press')
const now = 1_800_000_000_000
const hour = 3_600_000

function set(s: Station, kg: number, reps = 10, effort: Effort = 'work', at = now): WorkoutSet {
  return { id: 'set', stationId: s.id, kg, reps, effort, at, bodyKg: 80 }
}

function journal(sets: WorkoutSet[]): Diary {
  return {
    ...emptyDiary(),
    sessions: [{ id: 'current', name: 'Тест', startedAt: now, stationIds: [press.id], sets }],
  }
}

describe('Сетка оборудования', () => {
  it('показывает только регулировки конкретного упражнения', () => {
    for (const id of ['bridge', 'assisted', 'dips', 'hack', 'squat', 'smith-squat', 'db-curl', 'leg-raise']) {
      expect(setupFields(station(id)), id).toEqual([])
    }
    expect(setupFields(press)).toEqual(['seat', 'back'])
    expect(setupFields(station('pulldown'))).toEqual(['seat', 'pad', 'handle'])
    expect(setupFields(station('leg-press'))).toEqual(['back', 'angle'])
    expect(setupFields(station('leg-curl'))).toEqual(['seat', 'back', 'pad'])
    expect(setupFields(station('lying-curl'))).toEqual(['pad'])
    expect(setupFields(db)).toEqual(['angle'])
    for (const s of catalog.filter((item) => item.equipmentType === 'cable')) {
      expect(setupFields(s), s.id).toEqual(['pulley', 'handle'])
    }
    for (const [id, values] of Object.entries(seed(now).setups)) {
      expect(setupFields(station(id)), id).toEqual(expect.arrayContaining(Object.keys(values)))
    }
  })

  it('сохраняет настройки шаблона в своих станциях и поддерживает старые дневники', () => {
    for (const base of catalog) {
      const custom = stationSchema.parse({ ...base, templateId: base.id, id: 'mine', name: 'Мой тренажёр' })
      expect(setupFields(custom), base.id).toEqual(setupFields(base))
    }
    expect(setupFields({ ...station('bridge'), id: 'old' })).toEqual([])
    expect(setupFields({ ...press, id: 'old' })).toEqual(['seat', 'back'])
  })

  it('задаёт валидный каталог и предсказуемый порядок реального сопротивления', () => {
    expect(catalog.length).toBeGreaterThanOrEqual(34)
    expect(new Set(catalog.map((s) => s.id)).size).toBe(catalog.length)
    for (const s of catalog) {
      expect(stationSchema.safeParse(s).success).toBe(true)
      expect(validEquipment(s)).toBe(true)
      const grid = resistanceScale(s, 80)
      expect(grid).toContain(s.defaultKg)
      expect(grid.every((kg, i) => !i || load(s, kg, 80) > load(s, grid[i - 1], 80))).toBe(true)
    }
    for (const plan of programs) {
      expect(plan.stationIds.every((key) => station(key))).toBe(true)
    }
  })

  it('учитывает положение микровеса и границы стека', () => {
    const grid = weights(press, 80)
    expect(grid.slice(0, 5)).toEqual([5, 7.5, 10, 12.5, 15])
    expect(grid.at(-1)).toBe(110)
    expect(grid).not.toContain(52.3)
    expect(weights({ ...press, microKg: undefined }, 80)).not.toContain(57.5)
    expect(weights(station('crossover'), 80)[0]).toBe(2.5)
    expect(weights(station('cable-pull'), 80)[0]).toBe(5)
  })

  it('отвергает некорректные параметры пользовательского станка до построения сетки', () => {
    for (const stepKg of [1e-300, 0, Number.NaN, -5]) {
      expect(weights({ ...press, stepKg }, 80)).toEqual([])
    }
    expect(validEquipment({ ...press, microKg: 5 })).toBe(false)
    expect(validEquipment({ ...barbell, plates: [0.01] })).toBe(false)
    expect(weights({ ...barbell, plates: [] }, 80)).toEqual([])
    expect(weights({ ...barbell, baseWeightKg: -10 }, 80)).toEqual([])
    expect(validEquipment({ ...db, maxKg: 52 })).toBe(false)
    expect(validEquipment({ ...assisted, paired: true })).toBe(false)
    expect(validEquipment({ ...press, secondary: [press.primary] })).toBe(false)
  })

  it('собирает диски симметрично с учётом базы и неполного набора блинов', () => {
    expect(platesPerSide({ ...barbell, plates: [20, 10, 5, 2.5, 1.25] }, 95)).toEqual([20, 10, 5, 2.5])
    const limited = { ...barbell, plates: [20, 15] }
    expect(platesPerSide(limited, 80)).toEqual([15, 15])
    expect(weights(limited, 80)).not.toContain(70)
    expect(platesPerSide(limited, 70)).toEqual([])
    for (const [id, base] of [
      ['bench-press', 20],
      ['smith-press', 15],
      ['plate-row', 10],
      ['leg-press', 35],
    ] as const) {
      const s = station(id)
      const grid = weights(s, 80)
      expect(grid[0]).toBe(base)
      expect(grid[1]).toBe(base + 2.5)
      for (const kg of grid) {
        expect(platesPerSide(s, kg).reduce((sum, plate) => sum + 2 * plate, base)).toBe(kg)
      }
    }
  })

  it('различает вес одной гантели и сопротивление пары', () => {
    expect(weights(db, 80).slice(0, 12)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16])
    expect(weights(db, 80).at(-1)).toBe(50)
    expect(load(db, 16, 80) * 10).toBe(320)
    expect(load({ ...db, paired: false }, 16, 80)).toBe(16)
  })

  it('отсеивает недоступный противовес и использует измеренную массу', () => {
    expect(weights(assisted, 0)).toEqual([])
    expect(weights(station('hyper'), 0)).toEqual([])
    expect(weights(assisted, 80).at(-1)).toBe(75)
    expect(load(station('hyper'), 10, 80)).toBe(90)
    expect(load(assisted, 35, 80)).toBe(45)
    expect(load(assisted, 30, 80)).toBe(50)
    expect(e1rm(load(assisted, 30, 80), 10)).toBeGreaterThan(e1rm(load(assisted, 35, 80), 10))
    expect(floorLoad(assisted, 80, 47)).toBe(35)
  })
})

describe('Двойная прогрессия', () => {
  it('сначала увеличивает повторы и только после трёх полных подходов — нагрузку', () => {
    const one = set(press, 60, 11, 'easy')
    expect(advise(press, [one], 80)).toMatchObject({ kg: 60, reps: 12, nextKg: 60 })
    const top = set(press, 60, 12)
    expect(advise(press, [one, top, top], 80).nextKg).toBe(60)
    expect(advise(press, [top, top, top], 80)).toMatchObject({ nextKg: 62.5, nextReps: 8 })
    expect(advise(db, Array(3).fill(set(db, 20, 12)), 80).nextKg).toBe(22)
    expect(advise(barbell, Array(3).fill(set(barbell, 95, 12)), 80).nextKg).toBe(97.5)
    expect(advise(press, Array(3).fill(set(press, 110, 12)), 80).nextKg).toBe(110)
  })

  it('при прогрессии уменьшает противовес, при раннем отказе увеличивает', () => {
    const top = set(assisted, 35, 12)
    expect(advise(assisted, [top, top, top], 80).nextKg).toBe(30)
    expect(advise(assisted, [set(assisted, 35, 5, 'failure')], 80).kg).toBe(40)
    expect(advise(press, [set(press, 60, 6, 'failure')], 80).kg).toBe(52.5)
  })

  it('блокирует прогрессию при дискомфорте, даже после удачной серии', () => {
    const top = set(press, 60, 12)
    const result = advise(press, [set(press, 45, 12, 'pain'), top, top, top], 80)
    expect(result.nextKg).toBeLessThanOrEqual(45)
    expect(result.reason).toContain('замену')
  })
})

describe('Замена занятой станции', () => {
  it('подбирает от двух до четырёх физических аналогов стартового веса в полном зале', () => {
    for (const s of catalog) {
      const alternatives = substitutes(emptyDiary(), s, s.defaultKg, 80)
      expect(alternatives.length).toBeGreaterThanOrEqual(2)
      expect(alternatives.length).toBeLessThanOrEqual(4)
      for (const target of alternatives) {
        expect(target.station.id).not.toBe(s.id)
        expect(target.station.movement).toBe(s.movement)
        expect(target.station.primary).toBe(s.primary)
        expect(target.trial).toBe(true)
        expect(weights(target.station, 80)).toContain(target.kg)
        expect(load(target.station, target.kg, 80)).toBeLessThanOrEqual(load(s, s.defaultKg, 80) * 0.9 + 1e-8)
      }
    }
  })

  it('приоритет у личного рабочего веса с поправкой на усталость, скрытые исключены', () => {
    const diary = journal([set(press, 60), set(press, 60)])
    diary.sessions.unshift({
      id: 'last',
      name: 'Прошлая',
      stationIds: [db.id],
      startedAt: now - 4 * hour,
      endedAt: now - hour,
      sets: [set(db, 26, 10, 'work', now - 2 * hour)],
    })
    diary.hidden = ['plate-press']
    const alternatives = substitutes(diary, press, 60, 80)
    expect(alternatives[0]).toMatchObject({ station: db, kg: 24, trial: false })
    expect(alternatives.some((target) => target.station.id === 'plate-press')).toBe(false)
    expect(alternatives.find((target) => target.station.id === 'smith-press')?.kg).toBe(45)
  })

  it('округляет вниз по нагрузке, в том числе на обратной шкале', () => {
    const alternatives = substitutes(emptyDiary(), station('pulldown'), 60, 80)
    expect(alternatives.find((target) => target.station.id === assisted.id)?.kg).toBe(35)
    const light = substitutes(emptyDiary(), press, 5, 80)
    expect(light.some((item) => item.station.id === 'bench-press')).toBe(false)
  })

  it('ограничивает даже знакомые веса после дискомфорта и исключает проблемные станции', () => {
    const diary = journal([set(press, 40, 8, 'pain'), set(db, 20, 8, 'pain'), set(station('plate-press'), 70)])
    const alternatives = substitutes(diary, press, 60, 80)
    expect(alternatives.some((item) => item.station.id === db.id)).toBe(false)
    expect(alternatives[0].station.id).toBe('plate-press')
    for (const item of alternatives) expect(load(item.station, item.kg, 80)).toBeLessThan(40)
  })
})

describe('Восстановление и объём', () => {
  it('учитывает роль мышц, скользящие окна и время каждого подхода', () => {
    const diary = journal([set(press, 55), set(press, 60, 10, 'work', now - 36 * hour)])
    const volume = muscleVolume(diary, now)
    expect(volume.chest).toEqual({ sets: 2, freshness: 81 })
    expect(volume.triceps).toEqual({ sets: 1, freshness: 91 })
    expect(volume.glutes).toEqual({ sets: 0, freshness: 100 })
    expect(muscleVolume(diary, now + 72 * hour).chest).toEqual({ sets: 2, freshness: 100 })
    expect(muscleVolume(diary, now + 168 * hour).chest.sets).toBe(0)
    expect(muscleVolume(diary, now - 1).chest.sets).toBe(1)
  })
})

describe('Черновик из чата', () => {
  it('разбирает оба формата, кириллический разделитель, десятичную запятую и посадку', () => {
    expect(quickParse('верхний блок 57.5х10 рабочий сиденье 4', catalog)).toEqual({
      stationId: 'pulldown',
      kg: 57.5,
      reps: 10,
      effort: 'work',
      setup: { seat: 4 },
    })
    expect(quickParse('жим ногами 180 на 12 запас 2', catalog)).toEqual({
      stationId: 'leg-press',
      kg: 180,
      reps: 12,
      effort: 'easy',
      setup: {},
    })
    expect(quickParse('  КРОССОВЕР  12,5 кг × 9, ролик 19 рукоять канатная в отказ', catalog)).toEqual({
      stationId: 'crossover',
      kg: 12.5,
      reps: 9,
      effort: 'failure',
      setup: { pulley: 19, handle: 'Канатная' },
    })
    expect(quickParse('жим лежа 95x8 дискомфорт', catalog)?.effort).toBe('pain')
  })

  it('никогда не угадывает невозможный вес, неизвестное усилие или неоднозначное имя', () => {
    for (const input of [
      'жим 60x8',
      'верхний блок 52.3x10',
      'жим ногами 180х0',
      'верхний блок 50х8 спинка 21',
      'верхний блок 50х8 не знаю',
      'жим лежа 95х8 в отказ рабочий',
    ]) {
      expect(quickParse(input, catalog)).toBeNull()
    }
    expect(quickParse('жим лежа 95х8', [...catalog, { ...barbell, id: 'second' }])).toBeNull()
  })
})

it('демо воспроизводимо и содержит завершённые тренировки, активную сессию и реальные измерения', () => {
  const diary = validateDiary(seed(now))
  expect(diary).toEqual(seed(now))
  expect(diary.sessions.filter((s) => s.endedAt)).toHaveLength(28)
  expect(now - diary.sessions[0].startedAt).toBeGreaterThan(63 * 24 * hour)
  expect(diary.measurements.length).toBeGreaterThanOrEqual(10)
  const active = diary.sessions.at(-1)!
  expect(active.endedAt).toBeUndefined()
  expect(active.stationIds).toHaveLength(5)
  expect(active.sets.map((s) => s.kg)).toEqual([55, 60])
  for (const session of diary.sessions) {
    for (const item of session.sets) {
      expect(item.at).toBeGreaterThanOrEqual(session.startedAt)
      expect(item.at).toBeLessThanOrEqual(session.endedAt ?? now)
      expect(item.bodyKg).toBe(diary.measurements.findLast((m) => m.at <= item.at)?.bodyKg)
    }
  }
})
