import type { Goal, Station, WorkoutSet } from '../model.ts'
import { goalFor } from '../programs.ts'
import { floorLoad, load, resistanceScale } from './equipment.ts'
import { manualAllowed } from './stack.ts'

export function e1rm(loadKg: number, reps: number): number {
  return reps === 1 ? loadKg : loadKg * (1 + reps / 30)
}

// Warming up never earns a load increase, but discomfort still limits the load.
export function affectsAdvice(set: WorkoutSet) {
  return !set.warmup || set.effort === 'pain'
}

// A later manual increase must not erase an earlier discomfort signal.
export function painCeiling(station: Station, sets: WorkoutSet[]) {
  return sets.reduce(
    (limit, set) =>
      set.stationId === station.id && set.effort === 'pain'
        ? Math.min(limit, load(station, set.kg, set.bodyKg))
        : limit,
    Infinity,
  )
}

export function advise(station: Station, sets: WorkoutSet[], bodyKg: number, goal: Goal = goalFor(undefined, station)) {
  const { sets: setCount, minReps, maxReps } = goal
  const scale = resistanceScale(station, bodyKg)
  const history = sets.filter((set) => set.stationId === station.id && affectsAdvice(set))
  const last = history.at(-1)
  const sameScale = (set: WorkoutSet) => JSON.stringify(set.stackProfile) === JSON.stringify(station.stackProfile)
  // A user-supplied weight is repeatable, but tells us nothing about the next plate.
  const manual =
    last?.manualWeight && sameScale(last) && !scale.includes(last.kg) && manualAllowed(station, last.kg, bodyKg)
  if (manual) {
    scale.push(last.kg)
    scale.sort((a, b) => load(station, a, bodyKg) - load(station, b, bodyKg))
  }
  const start = scale.includes(station.defaultKg) ? station.defaultKg : scale[0]
  if (!last || !scale.length) {
    const initialReps = Math.floor((minReps + maxReps) / 2)
    return {
      kg: start ?? 0,
      reps: initialReps,
      nextKg: start ?? 0,
      nextReps: initialReps,
      reason: !scale.length ? 'Проверьте вес тела в замерах.' : 'Начните с запаса в два повтора.',
    }
  }
  const kg = scale.includes(last.kg)
    ? last.kg
    : (floorLoad(station, bodyKg, load(station, last.kg, bodyKg)) ?? scale[0])
  const index = scale.indexOf(kg)
  const lower = scale[Math.max(0, index - 1)]
  const higher = scale[index + 1]
  const ceiling = painCeiling(station, history)
  const pain = Number.isFinite(ceiling)

  if (pain || last.reps < minReps) {
    const limit = Math.min(ceiling, load(station, kg, bodyKg)) * 0.9
    const reduced = scale.findLast((weight) => load(station, weight, bodyKg) <= limit + 1e-8) ?? scale[0]
    return {
      kg: reduced,
      reps: minReps,
      nextKg: reduced,
      nextReps: minReps,
      reason: pain
        ? 'Прервите упражнение. Выберите щадящую замену без дискомфорта.'
        : reduced === kg
          ? 'Минимальная нагрузка. Попробуйте более лёгкое упражнение.'
          : `Меньше ${minReps} повт. Снизьте нагрузку.`,
    }
  }
  if (last.effort === 'failure') {
    return {
      kg: lower,
      reps: minReps,
      nextKg: kg,
      nextReps: minReps,
      reason: 'После отказа оставьте запас в следующем подходе.',
    }
  }
  const complete =
    history.length >= setCount &&
    history
      .slice(-setCount)
      .every((set) => sameScale(set) && set.reps >= maxReps && set.kg === kg && set.effort !== 'failure')
  if (complete && higher !== undefined && !manual) {
    return {
      kg,
      reps: maxReps,
      nextKg: higher,
      nextReps: minReps,
      reason: `Цель ${setCount} × ${maxReps} выполнена. На следующей тренировке добавьте один шаг.`,
    }
  }
  const target = Math.min(maxReps, last.reps + 1)
  return {
    kg,
    reps: last.effort === 'easy' ? target : Math.min(maxReps, last.reps),
    nextKg: kg,
    nextReps: target,
    reason:
      manual && complete
        ? 'Цель выполнена. Вес введён вручную, проверьте следующий шаг на тренажёре.'
        : !sameScale(last)
          ? 'Шкала изменилась. Проверьте вес перед подходом.'
          : complete
            ? 'Достигнут предел станка.'
            : `Стремитесь к ${setCount} × ${maxReps} с тем же весом.`,
  }
}
