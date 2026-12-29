import type { Station } from '../model.ts'
import { plateWeights } from './plateMath.ts'
import { roundedKg, stackWeights, supportsStack } from './stack.ts'

const inQuarters = (value: number) => value > 0 && value <= 1500 && Number.isInteger(value * 4)
const inHundredths = (value: number) => value > 0 && value <= 1500 && roundedKg(value) === value

export function weights(station: Station, bodyKg: number): number[] {
  const { equipmentType: type, stepKg, maxKg, microKg, baseWeightKg, plates } = station
  if (station.stackProfile) {
    const grid = stackWeights(station)
    if (type !== 'bodyweight_assisted') return grid
    return bodyKg >= 20 && bodyKg <= 450 ? grid.filter((kg) => kg < bodyKg) : []
  }
  const validMark = supportsStack(station) ? inHundredths : inQuarters
  if (maxKg !== undefined && !validMark(maxKg)) return []
  if (type === 'plate_loaded' || type === 'barbell' || type === 'smith') {
    if (baseWeightKg !== undefined && baseWeightKg !== 0 && !inQuarters(baseWeightKg)) return []
    if (plates && (!plates.length || plates.length > 20 || !plates.every(inQuarters))) return []
    return plateWeights(station)
  }
  if (type === 'dumbbell') {
    if (maxKg !== undefined && maxKg > 50) return []
    return Array.from({ length: 50 }, (_, i) => i + 1).filter(
      (kg) => kg >= 2 && kg <= (maxKg ?? 50) && (kg <= 10 || kg % 2 === 0),
    )
  }
  if ((type === 'bodyweight_assisted' || type === 'bodyweight_plus') && !(bodyKg >= 20 && bodyKg <= 450)) return []
  const step = stepKg ?? (type === 'cable' || type === 'bodyweight_plus' ? 2.5 : 5)
  const max = maxKg ?? (type === 'cable' || type === 'bodyweight_plus' ? 100 : 110)
  if (!validMark(step) || step < 0.1 || (microKg !== undefined && (!validMark(microKg) || microKg >= step))) return []
  const grid: number[] = []
  const stride = Math.round(step * 100)
  const end = Math.round(max * 100)
  for (let mark = type === 'bodyweight_plus' ? 0 : stride; mark <= end; mark += stride) {
    const kg = mark / 100
    if (type === 'bodyweight_assisted' && kg >= bodyKg) break
    grid.push(kg)
    if (microKg && roundedKg(kg + microKg) <= max && (type === 'stack' || type === 'cable'))
      grid.push(roundedKg(kg + microKg))
  }
  return grid
}

export function validEquipment(station: Station): boolean {
  const { equipmentType: type, secondary, primary, plates, baseWeightKg, stepKg, microKg } = station
  if (new Set(secondary).size !== secondary.length || secondary.includes(primary)) return false
  if (plates && new Set(plates).size !== plates.length) return false
  if (plates || baseWeightKg !== undefined) {
    if (type !== 'plate_loaded' && type !== 'smith' && type !== 'barbell') return false
  }
  if (station.paired !== undefined && type !== 'dumbbell') return false
  if (microKg && type !== 'stack' && type !== 'cable') return false
  if (stepKg && ['plate_loaded', 'barbell', 'smith', 'dumbbell'].includes(type)) return false
  return weights(station, 450).includes(station.defaultKg)
}

export function load(station: Station, kg: number, bodyKg: number): number {
  switch (station.equipmentType) {
    case 'bodyweight_assisted':
      return bodyKg - kg
    case 'bodyweight_plus':
      return bodyKg + kg
    case 'dumbbell':
      return station.paired === false ? kg : kg * 2
    default:
      return kg
  }
}

// Progression and substitutions operate on the same ordered resistance scale.
export function resistanceScale(station: Station, bodyKg: number) {
  const grid = weights(station, bodyKg)
  return station.equipmentType === 'bodyweight_assisted' ? grid.reverse() : grid
}

export function floorLoad(station: Station, bodyKg: number, target: number) {
  return resistanceScale(station, bodyKg).findLast((kg) => load(station, kg, bodyKg) <= target + 1e-8)
}
