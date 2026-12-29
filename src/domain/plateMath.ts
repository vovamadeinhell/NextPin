import type { Station } from '../model.ts'

export const plateSizes = [25, 20, 15, 10, 5, 2.5, 1.25] as const

export function baseWeight(station: Station) {
  const { equipmentType: type, baseWeightKg } = station
  return baseWeightKg ?? (type === 'barbell' ? 20 : type === 'smith' ? 15 : 10)
}

const racks = new Map<string, Uint16Array>()

export function singlePin(station: Station) {
  return station.equipmentType === 'plate_loaded' && (station.templateId ?? station.id) === 't-bar'
}

// Store the last plate for each reachable side load in quarter kilos. A greedy
// split can fail on a partial rack (e.g. 30 kg using only 20 and 15 kg plates).
function rack(available: readonly number[]) {
  const sizes = [...new Set(available)].sort((a, b) => b - a)
  const key = sizes.join(',')
  const existing = racks.get(key)
  if (existing) return existing
  const counts = new Uint16Array(6001).fill(0xffff)
  const last = new Uint16Array(counts.length)
  counts[0] = 0
  for (let sum = 1; sum < counts.length; sum++) {
    for (const kg of sizes) {
      const plate = kg * 4
      if (plate <= sum && counts[sum - plate] + 1 < counts[sum]) {
        counts[sum] = counts[sum - plate] + 1
        last[sum] = plate
      }
    }
  }
  if (racks.size >= 32) racks.clear()
  racks.set(key, last)
  return last
}

export function plateWeights(station: Station): number[] {
  const base = baseWeight(station)
  const max = station.maxKg ?? 400
  if (base > max) return []
  const options = [base]
  const units = singlePin(station) ? 4 : 2
  const last = rack(station.plates ?? plateSizes)
  for (let i = 1; i < last.length && base + i / units <= max; i++) {
    if (last[i]) options.push(base + i / units)
  }
  return options
}

export function platesPerSide(station: Station, kg: number): number[] {
  if (!['plate_loaded', 'barbell', 'smith'].includes(station.equipmentType)) return []
  const units = (kg - baseWeight(station)) * (singlePin(station) ? 4 : 2)
  const last = rack(station.plates ?? plateSizes)
  if (!last[units] || kg > (station.maxKg ?? 400)) return []
  const result: number[] = []
  for (let sum = units; sum > 0; sum -= last[sum]) result.push(last[sum] / 4)
  return result
}
