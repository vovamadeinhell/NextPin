import type { Diary, Station, StackProfile, WorkoutSet } from '../model.ts'
import { catalog } from './catalog.ts'
import { baseWeight } from './plateMath.ts'

export type MatrixKind = Exclude<StackProfile['kind'], 'metric' | 'labels'>
export const matrixOptions: { value: MatrixKind; label: string }[] = [
  { value: 'matrix240', label: 'Стек · 240 lb / 108 кг' },
  { value: 'matrix200', label: 'Стек · 200 lb / 90 кг' },
  { value: 'matrix265', label: 'Стек · 265 lb / 120 кг' },
  { value: 'matrix400', label: 'Стек · 400 lb / 180 кг' },
]
export type MatrixSetting = {
  pinLb: number
  pinKg: number
  dialLb: number
  dialKg: number
  totalLb: number
  kg: number
}
export const roundedKg = (n: number) => Math.round(n * 100) / 100

// Stack decals D1, D2 and D4 use rounded kg markings.
// Keep the index of the physical pin and dial, not a linear lb-to-kg conversion.
const d1 = [4.5, 9, 14, 18, 23, 27, 32, 36, 41, 45, 50, 54, 59, 63, 68, 72, 77, 81, 86, 90, 95, 99, 104, 108]
function buildMatrix(kind: MatrixKind) {
  const heavy = kind === 'matrix400'
  const pins = heavy
    ? Array.from({ length: 20 }, (_, i) => (i + 1) * 9)
    : kind === 'matrix265'
      ? [...d1.slice(0, 16), 79, 86, 93, 99, 107, 113, 120]
      : kind === 'matrix200'
        ? d1.slice(0, 20)
        : d1
  const increments = heavy ? [0, 2.3, 4.5, 6.8] : [0, 1.1, 2.3, 3.4]
  return pins.flatMap((pinKg, i) => {
    const pinLb = kind === 'matrix265' && i >= 16 ? 160 + (i - 15) * 15 : (i + 1) * (heavy ? 20 : 10)
    return increments.map((dialKg, j) => {
      const dialLb = j * (heavy ? 5 : 2.5)
      return { pinLb, pinKg, dialLb, dialKg, totalLb: pinLb + dialLb, kg: roundedKg(pinKg + dialKg) }
    })
  })
}
const matrices = new Map(matrixOptions.map(({ value }) => [value, buildMatrix(value)]))
export function matrixSettings(station: Station): MatrixSetting[] {
  const kind = station.stackProfile?.kind
  return kind && kind !== 'metric' && kind !== 'labels' ? (matrices.get(kind) ?? []) : []
}
export function matrixSetting(station: Station, kg: number) {
  return matrixSettings(station).find((s) => s.kg === kg)
}
export function matrixFromLb(station: Station, lb: number) {
  return matrixSettings(station).find((s) => s.totalLb === lb)?.kg
}

export function supportsStack(station: Station) {
  return ['stack', 'cable', 'bodyweight_assisted'].includes(station.equipmentType)
}
export function profileLabel(station: Station) {
  const profile = station.stackProfile
  if (!profile) return
  if (profile.kind === 'labels') return 'Своя шкала'
  if (profile.kind === 'metric') return 'Шаг ' + profile.stepKg.toLocaleString('ru-RU') + ' кг'
  return matrixOptions.find((o) => o.value === profile.kind)?.label
}
export function stackWeights(station: Station): number[] {
  const profile = station.stackProfile
  if (!profile || !supportsStack(station)) return []
  if (profile.kind === 'labels') return [...profile.labels]
  if (profile.kind !== 'metric') return matrixSettings(station).map((s) => s.kg)
  const { startKg, stepKg, maxKg, microKg } = profile
  const count = Math.round((maxKg - startKg) / stepKg)
  if (!Number.isInteger(count) || count < 1 || count > 500) return []
  const grid: number[] = []
  for (let i = 0; i <= count; i++) {
    const kg = roundedKg(startKg + i * stepKg)
    grid.push(kg)
    if (microKg && i < count) grid.push(roundedKg(kg + microKg))
  }
  return grid
}
export function exerciseStations(diary: Diary): Station[] {
  const all = [...catalog, ...diary.custom]
  if (!diary.stackProfiles) return all
  return all.map((station) => {
    const stackProfile = diary.stackProfiles?.[station.id]
    if (!stackProfile) return station
    const resolved = { ...station, stackProfile }
    const grid = stackWeights(resolved)
    const marks = matrixSettings(resolved).filter((setting) => !setting.dialLb)
    resolved.defaultKg =
      marks.findLast((s) => s.pinKg <= station.defaultKg)?.pinKg ??
      grid.findLast((kg) => kg <= station.defaultKg) ??
      grid[0] ??
      station.defaultKg
    return resolved
  })
}

// A correction must use the scale in force at the time of the set. Legacy
// records without a snapshot used the original template or custom station.
export function forSet(station: Station, set: WorkoutSet): Station {
  return { ...station, stackProfile: set.stackProfile }
}

export function manualAllowed(station: Station, kg: number, bodyKg: number) {
  if (!Number.isFinite(kg) || kg < 0 || Object.is(kg, -0) || kg > 1500 || roundedKg(kg) !== kg) return false
  const type = station.equipmentType
  if (type.startsWith('bodyweight') && !(bodyKg >= 20 && bodyKg <= 450)) return false
  if (type === 'bodyweight_assisted') return kg > 0 && kg < bodyKg
  if (type === 'bodyweight_plus') return true
  if (['barbell', 'plate_loaded', 'smith'].includes(type)) return kg >= baseWeight(station)
  return kg > 0
}
