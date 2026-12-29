import { describe, expect, it } from 'vitest'
import { Journal } from '../server/store.ts'
import { decode, encode } from '../src/backup.ts'
import type { Diary, Program } from '../src/model.ts'
import { goalFor, lastWorkout } from '../src/programs.ts'
import { project, reconcile, type Ledger } from '../src/queue.ts'
import { active, apply, emptyDiary, stations, validateDiary, type Action } from '../src/state.ts'

const pull = { sets: 4, minReps: 6, maxReps: 9, rest: 135 }
const press = { sets: 2, minReps: 15, maxReps: 15, rest: 60 }
const program: Program = {
  id: 'upper',
  name: 'Понедельник, «Верх»',
  exercises: [
    { stationId: 'pulldown', ...pull },
    { stationId: 'chest-press', ...press },
  ],
}
const save = { type: 'saveProgram', program } as const
const start = { type: 'startProgram', programId: program.id, sessionId: 'first', at: 10 } as const
const repeat = { type: 'repeatLast', sessionId: 'second', at: 40 } as const
const log: Action = {
  type: 'log',
  sessionId: 'first',
  set: { id: 'set1', stationId: 'pulldown', at: 15, kg: 50, reps: 8, bodyKg: 0, effort: 'work' },
}
const running = () => apply(apply(emptyDiary(), save), start)
const finished = () => apply(apply(running(), log), { type: 'finish', sessionId: 'first', at: 20 })

describe('Персональные программы', () => {
  it('редактирует порядок и цели по ID, удаление не меняет начатую тренировку', () => {
    const diary = running()
    const updated = {
      ...program,
      name: 'Среда',
      exercises: [program.exercises[1], { ...program.exercises[0], sets: 5 }],
    }
    const edited = apply(diary, { type: 'saveProgram', program: updated })
    expect(edited.programs).toEqual([updated])
    expect(diary.programs).toEqual([program])
    const deleted = apply(edited, { type: 'deleteProgram', programId: program.id })
    expect(deleted.programs ?? []).toEqual([])
    expect(active(deleted)).toMatchObject({
      name: program.name,
      stationIds: ['pulldown', 'chest-press'],
      goals: { pulldown: pull, 'chest-press': press },
    })
    const cancelled = apply(edited, { type: 'discardEmpty', sessionId: 'first' })
    expect(active(apply(cancelled, start))).toMatchObject({
      name: 'Среда',
      stationIds: ['chest-press', 'pulldown'],
      goals: { pulldown: { sets: 5 } },
    })
  })

  it('переносит цель на замену и сохраняет исходный план при отмене замены', () => {
    const swapped = apply(apply(running(), log), {
      type: 'swap',
      sessionId: 'first',
      from: 'pulldown',
      to: 'plate-pull',
    })
    expect(active(swapped)?.goals?.['plate-pull']).toEqual(pull)
    expect(swapped.programs).toEqual([program])
    const history = apply(swapped, { type: 'finish', sessionId: 'first', at: 20 })
    const next = active(apply(history, repeat))
    expect(next?.stationIds).toEqual(['plate-pull', 'chest-press'])
    expect(next?.goals?.['plate-pull']).toEqual(pull)
    const undone = apply(swapped, { type: 'swap', sessionId: 'first', from: 'plate-pull', to: 'pulldown' })
    expect(active(undone)?.goals?.pulldown).toEqual(pull)
    expect(validateDiary(undone)).toEqual(undone)
  })

  it('повторяет план последней непустой тренировки без подходов, даже если программа удалена', () => {
    const history = apply(finished(), { type: 'deleteProgram', programId: program.id })
    history.sessions.push({ id: 'empty', name: 'Тест', stationIds: ['row'], startedAt: 25, endedAt: 30, sets: [] })
    expect(lastWorkout(history)?.id).toBe('first')
    const next = apply(history, repeat)
    expect(active(next)).toMatchObject({
      id: 'second',
      name: program.name,
      stationIds: ['pulldown', 'chest-press'],
      startedAt: 40,
      sets: [],
      goals: { pulldown: pull, 'chest-press': press },
    })
    expect(next.sessions[0].sets).toEqual([log.set])
    expect(() => apply(next, { ...repeat, sessionId: 'third' })).toThrow()
    expect(() => apply(history, { ...start, sessionId: 'third', at: 50 })).toThrow()
    expect(() => apply(emptyDiary(), repeat)).toThrow()
  })

  it('не заменяет текущую тренировку и не пропускает скрытое упражнение при старте', () => {
    const history = finished()
    const newStart = { ...start, sessionId: 'new', at: 30 }
    const next = apply(history, repeat)
    const hidden = apply(history, { type: 'hide', stationId: 'chest-press', hidden: true })
    expect(validateDiary(hidden)).toEqual(hidden)
    expect(() => apply(next, newStart)).toThrow()
    expect(() => apply(hidden, newStart)).toThrow()
    expect(() => apply(hidden, repeat)).toThrow()
  })

  it('проверяет структуру программы и границы целей при записи и импорте', () => {
    const [item] = program.exercises
    const invalid = [
      { ...program, name: '   ' },
      { ...program, exercises: [] },
      { ...program, exercises: [item, item] },
      ...[
        { stationId: 'missing' },
        { sets: 0 },
        { sets: 21 },
        { sets: 1.5 },
        { minReps: 0 },
        { maxReps: 101 },
        { minReps: 10, maxReps: 9 },
        { rest: 29 },
        { rest: 601 },
      ].map((patch) => ({
        ...program,
        exercises: [{ ...item, ...patch }],
      })),
    ]
    for (const bad of invalid) {
      expect(() => apply(emptyDiary(), { type: 'saveProgram', program: bad })).toThrow()
      expect(() => validateDiary({ ...emptyDiary(), programs: [bad] })).toThrow()
    }
    expect(() => validateDiary({ ...emptyDiary(), programs: [program, program] })).toThrow()
  })

  it('не превышает лимиты тренировки и разрешает редактирование заполненной библиотеки', () => {
    const exercises = stations(emptyDiary())
      .slice(0, 51)
      .map(({ id }) => ({ ...pull, stationId: id, sets: 20 }))
    expect(() => apply(emptyDiary(), { type: 'saveProgram', program: { ...program, exercises } })).toThrow()
    const programs = Array.from({ length: 100 }, (_, i) => ({ ...program, id: 'p' + i, name: 'День ' + i }))
    const full = validateDiary({ ...emptyDiary(), programs })
    expect(() => apply(full, save)).toThrow()
    const edited = apply(full, { type: 'saveProgram', program: { ...program, id: programs[0].id } })
    expect(edited.programs).toHaveLength(100)
    expect(edited.programs).toContainEqual({ ...program, id: programs[0].id })
  })

  it.each(['json', 'csv'] as const)('сохраняет программу и независимый снимок тренировки в %s', (format) => {
    const diary = apply(finished(), { type: 'saveProgram', program: { ...program, exercises: [program.exercises[1]] } })
    const restored = apply(emptyDiary(), { type: 'import', diary: decode(encode(diary, format)) })
    expect(restored).toEqual(diary)
  })

  it('открывает старый дневник без программ и повторяет тренировку с обычными целями станции', () => {
    const legacy: Diary = {
      ...emptyDiary(),
      sessions: [
        {
          id: 'old',
          name: 'Свободная тренировка',
          stationIds: ['plate-pull'],
          startedAt: 10,
          endedAt: 20,
          sets: [{ ...log.set, stationId: 'plate-pull' }],
        },
      ],
    }
    delete legacy.programs
    const old = decode(JSON.stringify(legacy))
    const station = stations(old).find((s) => s.id === 'plate-pull')!
    const defaults = { sets: 3, minReps: 8, maxReps: 12, rest: station.rest }
    expect(goalFor(old.sessions[0], station)).toEqual(defaults)
    expect(goalFor(active(apply(old, repeat)), station)).toEqual(defaults)
  })

  it('синхронизирует офлайн-создание, старт и подход с SQLite один раз и останавливает конфликт правок', () => {
    const db = new Journal(':memory:')
    try {
      const base = db.read(7)
      const pending = [save, start, log].map((action, i) => ({ operationId: 'op-' + i, action }))
      let ledger: Ledger = JSON.parse(JSON.stringify({ base, pending }))
      const expected = project(ledger)
      const remote = {
        revision: base.revision + 1,
        diary: apply(base.diary, { type: 'saveProgram', program: { ...program, name: 'Среда' } }),
      }
      expect(reconcile(ledger, remote, false)).toBeNull()
      for (const op of pending) {
        const input = { ...op, revision: ledger.base.revision }
        const result = db.commit(7, input)
        expect(result.status).toBe(200)
        expect(db.commit(7, input)).toEqual(result)
        ledger = reconcile(ledger, result.snapshot, true)!
        expect(project(ledger)).toEqual(expected)
      }
      expect(ledger.pending).toEqual([])
      expect(db.read(7).diary).toEqual(expected)
      expect(db.read(8).diary).toEqual(emptyDiary())
    } finally {
      db.close()
    }
  })
})
