import { describe, expect, it } from 'vitest'
import { catalog, load, setupFields, substitutes, weights } from '../src/domain/index.ts'
import { exerciseStations } from '../src/domain/stack.ts'
import { emptyDiary } from '../src/state.ts'

const station = (id: string) => catalog.find((s) => s.id === id)!

describe('Базовые упражнения и тренажёры', () => {
  it('не предлагает настраивать посадку у свободных движений и станков без сиденья', () => {
    for (const id of [
      'pull-up',
      'chin-up',
      'parallel-dips',
      'push-up',
      'db-single-row',
      'db-overhead-standing',
      't-bar',
      'pendulum',
      'bulgarian',
      'bridge-floor',
      'bar-bridge',
      'hanging-raise',
      'wheel',
    ]) {
      expect(setupFields(station(id)), id).toEqual([])
    }
    expect(setupFields(station('seated-row'))).toEqual(['seat'])
    expect(setupFields(station('machine-dip'))).toEqual(['seat'])
    expect(setupFields(station('standing-leg-curl'))).toEqual(['pad'])
    expect(setupFields(station('leg-press-calf'))).toEqual(setupFields(station('leg-press')))
    expect(setupFields(station('bench-crunch'))).toEqual(['angle'])
    expect(setupFields(station('incline-curl'))).toEqual(['angle'])
    expect(setupFields(station('face-pull'))).toEqual(['pulley', 'handle'])
  })

  it('отличает отягощение на турнике и брусьях от помощи противовеса', () => {
    for (const [free, assisted] of [
      ['pull-up', 'assisted'],
      ['parallel-dips', 'dips'],
    ]) {
      expect(weights(station(free), 0)).toEqual([])
      expect(weights(station(free), 80)[0]).toBe(0)
      expect(load(station(free), 10, 80)).toBe(90)
      expect(load(station(assisted), 10, 80)).toBe(70)
      const diary = emptyDiary()
      diary.hidden = catalog.filter((s) => s.id !== free && s.id !== assisted).map((s) => s.id)
      const alternatives = substitutes(diary, station(free), 0, 80)
      expect(alternatives.map((a) => a.station.id)).toEqual([assisted])
      expect(load(station(assisted), alternatives[0].kg, 80)).toBeLessThan(80)
      expect(substitutes(diary, station(assisted), 10, 80)).toEqual([])
    }
  })

  it('учитывает одну гантель и пару при одинаковой цифре на снаряде', () => {
    for (const id of [
      'db-single-row',
      'db-pullover',
      'concentration-curl',
      'db-overhead-triceps',
      'single-front-raise',
    ])
      expect(load(station(id), 10, 80), id).toBe(10)
    for (const id of ['db-row', 'db-bulgarian', 'db-step-up', 'db-shrug', 'incline-curl', 'db-front-raise'])
      expect(load(station(id), 10, 80), id).toBe(20)
  })

  it('отделяет шкалу нового тренажёра от похожего движения и не предлагает его после скрытия', () => {
    const diary = emptyDiary()
    diary.stackProfiles = { 'machine-dip': { kind: 'labels', labels: [7, 14, 21, 28, 35] } }
    const machine = exerciseStations(diary).find((s) => s.id === 'machine-dip')!
    expect(weights(machine, 80)).toEqual([7, 14, 21, 28, 35])
    expect(weights(station('machine-dip'), 80)).toContain(30)
    const options = () => substitutes(diary, station('close-grip'), 30, 80)
    expect(options().find((a) => a.station.id === 'machine-dip')?.kg).toBe(21)
    diary.hidden.push('machine-dip')
    expect(options().map((a) => a.station.id)).not.toContain('machine-dip')
  })
})
