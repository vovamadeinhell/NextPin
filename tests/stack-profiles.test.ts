import { advise } from '../src/domain/progression.ts'
import { describe, expect, it } from 'vitest'
import { InvalidOperation, Journal } from '../server/store.ts'
import { decode, encode } from '../src/backup.ts'
import { catalog, resistanceScale, weights } from '../src/domain/index.ts'
import { forSet, matrixFromLb, matrixSetting, matrixSettings } from '../src/domain/stack.ts'
import { exerciseStats } from '../src/domain/statistics.ts'
import { stackProfileSchema, type Diary, type StackProfile, type WorkoutSet } from '../src/model.ts'
import { previousWorkSet } from '../src/programs.ts'
import { project, reconcile } from '../src/queue.ts'
import { active, apply, emptyDiary, stations, validateDiary } from '../src/state.ts'

const sessionId = 'training'
const stationId = 'chest-press'
const matrix = { kind: 'matrix240' } as const
const metric = { kind: 'metric', startKg: 4.25, stepKg: 4.5, maxKg: 17.75, microKg: 1.25 } as const
const labels = { kind: 'labels', labels: [3.75, 6, 12.5, 13.25] } as const satisfies StackProfile
const configure = (profile: StackProfile | null, id = stationId) =>
  ({ type: 'stackProfile', stationId: id, profile }) as const
const configured = (profile: StackProfile) => apply(emptyDiary(), configure(profile))
const station = (d: Diary, id = stationId) => stations(d).find((s) => s.id === id)!
const log = (kg: number, extra: Partial<WorkoutSet> = {}) =>
  ({
    type: 'log',
    sessionId,
    set: { id: 'set', stationId, kg, reps: 10, effort: 'work', at: 1, bodyKg: 80, ...extra },
  }) as const
const edit = (kg: number) => ({ type: 'editSet', sessionId, setId: 'set', kg, reps: 11, effort: 'work' }) as const

describe('Стек · штырь и довесок', () => {
  it.each([
    ['matrix240', 24, 247.5, 111.4],
    ['matrix200', 20, 207.5, 93.4],
    ['matrix265', 23, 272.5, 123.4],
    ['matrix400', 20, 415, 186.8],
  ] as const)('%s однозначно кодирует каждое физическое положение в обеих шкалах', (kind, pins, maxLb, maxKg) => {
    const s = station(configured({ kind }))
    const settings = matrixSettings(s)
    const grid = weights(s, 80)
    expect(settings).toHaveLength(pins * 4)
    expect(grid).toEqual(settings.map((x) => x.kg))
    expect(grid.every((kg, i) => !i || kg > grid[i - 1])).toBe(true)
    expect(settings.slice(0, 4).map(({ dialLb, dialKg }) => [dialLb, dialKg])).toEqual(
      kind === 'matrix400'
        ? [
            [0, 0],
            [5, 2.3],
            [10, 4.5],
            [15, 6.8],
          ]
        : [
            [0, 0],
            [2.5, 1.1],
            [5, 2.3],
            [7.5, 3.4],
          ],
    )
    expect(settings[0]).toMatchObject(kind === 'matrix400' ? { totalLb: 20, kg: 9 } : { totalLb: 10, kg: 4.5 })
    expect(settings.at(-1)).toMatchObject({ totalLb: maxLb, kg: maxKg })
    for (const x of settings) {
      expect(matrixFromLb(s, x.totalLb)).toBe(x.kg)
      expect(matrixSetting(s, x.kg)).toEqual(x)
    }
    expect(matrixFromLb(s, maxLb + 2.5)).toBeUndefined()
    expect(matrixSetting(s, 0)).toBeUndefined()
    expect(matrixSetting(s, maxKg + 0.01)).toBeUndefined()
  })

  it('использует отметки на табличке жима 240 lb, включая округления и последний штырь', () => {
    const s = station(configured(matrix))
    expect(
      matrixSettings(s)
        .filter((x) => !x.dialLb)
        .map((x) => x.pinKg),
    ).toEqual([4.5, 9, 14, 18, 23, 27, 32, 36, 41, 45, 50, 54, 59, 63, 68, 72, 77, 81, 86, 90, 95, 99, 104, 108])
    expect(matrixSetting(s, 110.3)).toEqual({ pinLb: 240, pinKg: 108, dialLb: 5, dialKg: 2.3, totalLb: 245, kg: 110.3 })
    expect(s.defaultKg).toBe(36)
    expect(matrixSetting(s, 40)).toBeUndefined()
    expect(matrixFromLb(station(configured({ kind: 'matrix200' })), 210)).toBeUndefined()
  })

  it('учитывает переход с 10 на 15 lb на стеке 265 lb и другую шкалу на 400 lb', () => {
    const s = station(configured({ kind: 'matrix265' }))
    expect(
      matrixSettings(s)
        .filter((x) => x.pinLb >= 160 && !x.dialLb)
        .map((x) => [x.pinLb, x.pinKg]),
    ).toEqual([
      [160, 72],
      [175, 79],
      [190, 86],
      [205, 93],
      [220, 99],
      [235, 107],
      [250, 113],
      [265, 120],
    ])
    expect(matrixFromLb(s, 167.5)).toBe(75.4)
    for (const lb of [170, 172.5, 185, 187.5, 260, 262.5]) expect(matrixFromLb(s, lb)).toBeUndefined()
    const heavy = station(configured({ kind: 'matrix400' }))
    expect(matrixFromLb(heavy, 22.5)).toBeUndefined()
    expect(matrixFromLb(heavy, 35)).toBe(15.8)
    expect(matrixFromLb(heavy, 40)).toBe(18)
  })
})

describe('Личные шкалы', () => {
  it('начинает с первой отметки, учитывает добавку между плитами и не превышает максимум', () => {
    const s = station(configured(metric))
    expect(weights(s, 80)).toEqual([4.25, 5.5, 8.75, 10, 13.25, 14.5, 17.75])
    expect(s.defaultKg).toBe(17.75)
    const fine = station(configured({ kind: 'metric', startKg: 0.1, stepKg: 0.1, maxKg: 50.1 }))
    expect(weights(fine, 80)).toHaveLength(501)
    expect(weights(fine, 80).slice(0, 4)).toEqual([0.1, 0.2, 0.3, 0.4])
    expect(matrixSettings(fine)).toEqual([])
  })

  it('оставляет только заданные отметки и ограничивает противовес фактической массой тела', () => {
    const custom = { ...catalog.find((s) => s.id === 'cable-pull')!, id: 'cable-A' }
    const d = apply(apply(emptyDiary(), { type: 'custom', station: custom }), configure(labels, custom.id))
    expect(weights(station(d, custom.id), 80)).toEqual(labels.labels)
    const measured = apply(d, { type: 'measure', value: { at: 1, bodyKg: 80 } })
    const assisted = apply(measured, configure({ kind: 'labels', labels: [10, 40.25, 79.99, 80, 85] }, 'assisted'))
    const s = station(assisted, 'assisted')
    expect(weights(s, 0)).toEqual([])
    expect(resistanceScale(s, 80)).toEqual([79.99, 40.25, 10])
    expect(weights(s, 80)).toEqual([10, 40.25, 79.99])
    expect(validateDiary(assisted)).toEqual(assisted)
  })

  it('отклоняет недостижимый максимум, некорректные шаги, дубли и слишком большие шкалы при импорте', () => {
    for (const profile of [
      { ...metric, startKg: 0 },
      { ...metric, stepKg: 0 },
      { ...metric, maxKg: 18 },
      { ...metric, maxKg: metric.startKg },
      { ...metric, microKg: 0 },
      { ...metric, microKg: 4.5 },
      { ...metric, microKg: 4.51 },
      { kind: 'metric', startKg: 1, stepKg: 0.1, maxKg: 51.1 },
      ...[
        [1],
        [1, 0],
        [0, 1],
        [2, 1],
        [1, 1],
        [1, 1.001],
        [1, 1500.01],
        Array.from({ length: 101 }, (_, i) => i + 1),
      ].map((labels) => ({ kind: 'labels', labels })),
      { kind: 'matrix999' },
      { ...matrix, stepKg: 2.5 },
    ]) {
      expect(stackProfileSchema.safeParse(profile).success).toBe(false)
      expect(() => decode(JSON.stringify({ ...emptyDiary(), stackProfiles: { [stationId]: profile } }))).toThrow()
    }
    for (const id of ['missing', 'db-press', 'plate-press', 'bench-press', 'smith-press', 'hyper']) {
      expect(() => apply(emptyDiary(), configure(matrix, id))).toThrow()
      expect(() => validateDiary({ ...emptyDiary(), stackProfiles: { [id]: matrix } })).toThrow()
    }
  })
})

describe('Запись и история', () => {
  it('проверяет новую запись по текущей шкале, даже если клиент подставил другую', () => {
    const d = configured(matrix)
    expect(() => apply(d, log(40))).toThrow()
    expect(() => apply(d, log(40, { stackProfile: { kind: 'labels', labels: [40, 50] } }))).toThrow()
    expect(() => apply(emptyDiary(), log(46.1, { stackProfile: matrix }))).toThrow()
    const saved = apply(d, log(46.1, { stackProfile: metric }))
    expect(active(saved)?.sets[0]).toMatchObject({ kg: 46.1, stackProfile: matrix })
    const damaged = structuredClone(saved)
    damaged.sessions[0].sets[0].kg = 40
    expect(() => apply(emptyDiary(), { type: 'import', diary: damaged })).toThrow()
  })

  it('разрешает произвольный вес только явно и снимает флаг при переходе на сетку', () => {
    const d = configured(matrix)
    expect(() => apply(d, log(48.75, { manualWeight: false }))).toThrow()
    const saved = apply(d, log(48.75, { manualWeight: true }))
    const same = apply(saved, edit(48.75))
    expect(active(same)?.sets[0]).toMatchObject({ manualWeight: true, kg: 48.75, reps: 11 })
    expect(() => apply(same, edit(48.76))).toThrow()
    const changed = apply(same, { ...edit(48.76), manualWeight: true })
    expect(active(changed)?.sets[0].kg).toBe(48.76)
    expect(active(apply(changed, edit(45)))?.sets[0]).not.toHaveProperty('manualWeight')
  })

  it('ручной ввод соблюдает пределы массы, точность, массу грифа и ограничения противовеса', () => {
    const d = apply(emptyDiary(), { type: 'measure', value: { at: 1, bodyKg: 80 } })
    const manual = (kg: number, id = stationId) => apply(d, log(kg, { stationId: id, manualWeight: true }))
    for (const kg of [0, -1, Number.NaN, Infinity, 1.001, 1500.01]) expect(() => manual(kg)).toThrow()
    for (const kg of [0.01, 1500]) expect(active(manual(kg))?.sets[0].kg).toBe(kg)
    expect(() => manual(19.99, 'bench-press')).toThrow()
    expect(() => manual(80, 'assisted')).toThrow()
    expect(() => manual(81, 'assisted')).toThrow()
    expect(() => manual(79.99, 'assisted')).not.toThrow()
    expect(() => manual(0, 'hyper')).not.toThrow()
  })

  it.each(['json', 'csv'] as const)(
    'сохраняет текущую и прежние шкалы, ручной вес и подходы без профиля в %s',
    (format) => {
      const old = apply(emptyDiary(), log(42.5))
      const changed = apply(old, configure(matrix))
      const second = apply(changed, log(46.1, { id: 'second', at: 2 }))
      const third = apply(apply(second, configure(labels)), log(13.25, { id: 'third', at: 3 }))
      const manual = apply(third, log(12.34, { id: 'manual', at: 4, manualWeight: true }))
      const closed = apply(manual, { type: 'finish', sessionId, at: 5 })
      const current = apply(apply(closed, configure(metric)), configure(labels, 'pulldown'))
      const copy = apply(emptyDiary(), { type: 'import', diary: decode(encode(current, format)) })
      expect(copy).toEqual(current)
      expect(copy.stackProfiles).toEqual({ [stationId]: metric, pulldown: labels })
      expect(copy.sessions[0].sets.map((s) => s.kg)).toEqual([42.5, 46.1, 13.25, 12.34])
      expect(copy.sessions[0].sets.map((s) => s.stackProfile)).toEqual([undefined, matrix, labels, labels])
      expect(previousWorkSet(copy, stationId)).toMatchObject({ kg: 12.34, manualWeight: true })
      expect(exerciseStats(copy.sessions, station(copy)).records?.weight.value).toBe(46.1)
      expect(() => apply(copy, edit(4.25))).toThrow()
      const corrected = apply(apply(copy, edit(47.5)), { ...edit(47.3), setId: 'second' })
      const reset = apply(corrected, configure(null))
      expect(reset.stackProfiles).toEqual({ pulldown: labels })
      expect(reset.sessions[0].sets.map((s) => s.kg)).toEqual([47.5, 47.3, 13.25, 12.34])
      expect(validateDiary(reset)).toEqual(reset)
      expect(matrixSetting(forSet(station(reset), reset.sessions[0].sets[1]), 47.3)).toMatchObject({
        pinLb: 100,
        dialLb: 5,
      })
      expect(() => apply(reset, { ...edit(47.5), setId: 'second' })).toThrow()
    },
  )

  it('возвращает удалённый подход с исходной шкалой после сброса настроек', () => {
    const saved = apply(configured(matrix), log(46.1))
    const set = active(saved)!.sets[0]
    const removed = apply(saved, { type: 'remove', sessionId, setId: set.id })
    const reset = apply(removed, configure(null))
    const restored = apply(reset, { type: 'restore', sessionId, set })
    expect(active(restored)?.sets).toEqual([set])
    expect(validateDiary(restored)).toEqual(restored)
  })

  it('изолирует настройки пользователей и тренажёров, при отказе сохраняет ревизию', () => {
    const db = new Journal(':memory:')
    try {
      const revision = db.read(1).revision
      const result = db.commit(1, { revision, operationId: 'profile', action: configure(matrix) })
      expect(result.status).toBe(200)
      const operation = { revision: result.snapshot.revision, operationId: 'record', action: log(40) }
      expect(() => db.commit(1, operation)).toThrow(InvalidOperation)
      expect(db.read(1)).toEqual(result.snapshot)
      expect(station(db.read(1).diary, 'pulldown').stackProfile).toBeUndefined()
      expect(station(db.read(2).diary).stackProfile).toBeUndefined()
      expect(db.commit(2, { ...operation, revision: db.read(2).revision }).status).toBe(200)
      expect(catalog.find((s) => s.id === stationId)?.stackProfile).toBeUndefined()
    } finally {
      db.close()
    }
  })

  it('не переносит офлайн-подход на другую шкалу того же тренажёра даже при совпадении веса', () => {
    const diary = apply(emptyDiary(), log(45))
    const ledger = {
      base: { diary, revision: 1 },
      pending: [{ operationId: 'offline', action: log(45, { id: 'offline', at: 2 }) }],
    }
    const remote = (id: string) => ({ diary: apply(diary, configure(matrix, id)), revision: 2 })
    expect(reconcile(ledger, remote(stationId), false)).toBeNull()
    const merged = reconcile(ledger, remote('pulldown'), false)
    expect(active(project(merged!))?.sets).toHaveLength(2)
  })
})

describe('Подбор веса после настройки шкалы', () => {
  const s = station(configured(matrix))
  const series = (kg: number, extra: Partial<WorkoutSet> = {}) =>
    Array.from({ length: 3 }, (_, i) => log(kg, { id: 's' + i, at: i + 1, reps: 12, ...extra }).set)
  it('подбирает ближайшую отметку снизу и не повышает вес за подходы на другой шкале', () => {
    expect(advise(s, series(60), 80)).toMatchObject({ kg: 59, nextKg: 59 })
    expect(advise(s, series(50), 80)).toMatchObject({ kg: 50, nextKg: 50 })
    expect(advise(s, series(50, { stackProfile: matrix }), 80)).toMatchObject({ kg: 50, nextKg: 51.1 })
  })
  it('сохраняет ручное значение, учитывает разминку и ограничения при дискомфорте', () => {
    // 52.3 itself is a valid pin and dial setting (110 lb pin + 5 lb on the dial).
    expect(advise(s, series(52.3, { stackProfile: matrix }), 80).nextKg).toBe(53.4)
    const sets = series(52.35, { manualWeight: true, stackProfile: matrix })
    expect(advise(s, sets, 80)).toMatchObject({ kg: 52.35, nextKg: 52.35 })
    expect(advise(s, [...sets, log(27, { warmup: true }).set], 80).kg).toBe(52.35)
    expect(advise(s, [...sets, log(27, { warmup: true, effort: 'pain' }).set], 80).kg).toBeLessThanOrEqual(24.3)
    expect(advise(station(emptyDiary()), sets, 80).kg).toBe(50)
  })
})

it('строит дробную шкалу при создании станции без погрешности накопления', () => {
  const custom = {
    ...station(emptyDiary()),
    id: 'new',
    name: 'Мой блок',
    stepKg: 4.6,
    microKg: 1.15,
    defaultKg: 4.6,
    maxKg: 46,
  }
  const d = apply(emptyDiary(), { type: 'custom', station: custom })
  const w = weights(station(d, 'new'), 80)
  expect(w.slice(-4)).toEqual([37.95, 41.4, 42.55, 46])
  expect(w).toHaveLength(19)
  expect(validateDiary(d)).toEqual(d)
})
