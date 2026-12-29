import type { Effort, Setup, Station } from '../model.ts'
import { handles } from './catalog.ts'
import { weights } from './equipment.ts'
import { manualAllowed, matrixFromLb, matrixSettings } from './stack.ts'
import { preferredBodyweightStation, preferredRepStation, stationKey } from './stationNames.ts'

const normalize = (text: string) => text.toLowerCase().replaceAll('ё', 'е').replace(/\s+/gu, ' ').trim()
const setupKeys = {
  сиденье: 'seat',
  сидение: 'seat',
  спинка: 'back',
  валик: 'pad',
  угол: 'angle',
  вылет: 'angle',
  ролик: 'pulley',
  высота: 'pulley',
} as const

type Draft = {
  stationId: string
  kg: number
  reps: number
  effort: Effort
  setup: Setup
  warmup?: boolean
  manualWeight?: boolean
}
export type ParseIssue =
  | { error: 'stopped' }
  | { error: 'format' | 'unknown' | 'ambiguous' | 'reps' | 'details' | 'body' | 'pounds' }
  | { error: 'counterweight'; bodyKg: number }
  | { error: 'incomplete'; name: string; kg: number }
  | { error: 'weight'; value: number; unit: 'кг' | 'lb'; grid: number[]; manual?: boolean }
type ParseResult = { draft: Draft; station: Station } | ParseIssue

export function quickParse(text: string, stations: Station[]): Draft | null {
  const result = parseSet(text, stations, 450)
  return 'draft' in result ? result.draft : null
}

export function parseSet(
  text: string,
  stations: Station[],
  bodyKg: number,
  stopped?: (stationId: string) => boolean,
): ParseResult {
  if (text.length > 1000) return { error: 'format' }
  const input = normalize(text).replace(/ (?:плюс |\+ *)(?=\d)/u, ' +')
  const match =
    /^(.+?) ([+\-−]?\d{1,4}(?:[.,]\d{1,2})?) *(?:(кг|lbs?|фунт(?:а|ов)?) *)?(?:х|x|×|\*|на) *([-−]?\d{1,3})(?: (?:раза?|повтор(?:а|ов|ений|ения)?))?(?:[ ,;]+(.*))?$/u.exec(
      input,
    )
  const weight = match?.[2] ?? '0'
  const value = Number(weight.replace(',', '.').replace('−', '-'))
  const extra = weight.startsWith('+')
  const find = (label: string, repsOnly: boolean) => {
    const key = stationKey(label)
    const target =
      repsOnly || (match && value === 0) ? preferredRepStation(key) : preferredBodyweightStation(key, !extra)
    // Only skip the built-in alias displaced by the shorthand. A custom
    // station with the same name must still trigger the ambiguity check.
    const other = target === 'air-squat' ? 'squat' : preferredBodyweightStation(key, false)
    return stations.filter((s) => {
      if (s.id === target) return true
      if (target && s.id === other) return false
      return [s.name, ...s.aliases].some((alias) => stationKey(alias) === key)
    })
  }
  const resolve = (name: string, repsOnly: boolean) => {
    const choices = find(name, repsOnly)
    // A custom station's full name takes precedence over a warm-up prefix.
    if (!choices.length && name.startsWith('разминка ')) {
      return { choices: find(name.slice('разминка '.length), repsOnly), warmup: true }
    }
    return { choices, warmup: false }
  }
  const name = match?.[1] ?? input
  let { choices, warmup } = resolve(name, false)
  // Try a single number only after checking full labels such as «жим ногами 45».
  const short =
    !match && !choices.length
      ? /^(.+?) (?:на )?(\d{1,3})(?: (?:раза?|повтор(?:а|ов|ений|ения)?))?(?:[ ,;]+(.*))?$/u.exec(input)
      : null
  if (short) ({ choices, warmup } = resolve(short[1], true))
  if (choices.length > 1) return { error: 'ambiguous' }
  const station = choices[0]
  if (!station) return { error: match ? 'unknown' : 'format' }
  if ((short || extra) && station.equipmentType !== 'bodyweight_plus') return { error: 'format' }
  if (station.equipmentType === 'bodyweight_plus') {
    const label = stationKey(short?.[1] ?? name)
    if (value > 0 && / (?:со своим|с собственным) весом$/u.test(label)) return { error: 'format' }
    if (value === 0 && (extra || / с (?:весом|отягощением|блином)$/u.test(label))) return { error: 'format' }
  }
  // Resolve aliases and ambiguity first, but never suggest a weight for a stopped exercise.
  if (stopped?.(station.id)) return { error: 'stopped' }
  const grid = weights(station, bodyKg)
  const emptyScale = () =>
    station.equipmentType === 'bodyweight_assisted' && bodyKg > 0
      ? { error: 'counterweight' as const, bodyKg }
      : { error: 'body' as const }
  if (!match && !short) {
    if (!grid.length) return emptyScale()
    const kg = grid.reduce((a, b) => (Math.abs(a - station.defaultKg) <= Math.abs(b - station.defaultKg) ? a : b))
    return { error: 'incomplete', name, kg }
  }
  const unit = match?.[3]
  const reps = Number(match?.[4] ?? short?.[2])
  const tail = match?.[5] ?? short?.[3] ?? ''
  if (!Number.isInteger(reps) || reps < 1 || reps > 100) return { error: 'reps' }
  if (Object.is(value, -0)) return { error: 'format' }
  const inPounds = unit && unit !== 'кг'
  const kg = inPounds ? matrixFromLb(station, value) : value
  if (kg === undefined || (inPounds && !grid.includes(kg))) {
    const settings = matrixSettings(station)
    if (!settings.length) return { error: 'pounds' }
    if (!grid.length) return emptyScale()
    const pounds = settings.filter((s) => grid.includes(s.kg)).map((s) => s.totalLb)
    return { error: 'weight', value, unit: 'lb', grid: pounds }
  }
  const manualWeight = !grid.includes(kg)
  if (manualWeight) {
    const manual = manualAllowed(station, kg, bodyKg)
    if (!grid.length && !manual) return emptyScale()
    if (!manual || unit !== 'кг') return { error: 'weight', value, unit: 'кг', grid, manual }
  }

  let effort: Effort | undefined
  const setup: Setup = {}
  let rest = tail.trim()
  while (rest) {
    const kind = /^разминка(?=$|[ ,;])/u.exec(rest)
    const rating = /^(запас *(?:[2-9]\+?)?|рабочий|рабочая|в отказ|отказ|дискомфорт)(?=$|[ ,;])/u.exec(rest)
    const position = /^(сиденье|сидение|спинка|валик|угол|вылет|ролик|высота) *[:=]? *(\d{1,2})(?=$|[ ,;])/u.exec(rest)
    const handle = handles.find((h) => rest.startsWith('рукоять ' + normalize(h)))
    if (kind && !warmup) {
      warmup = true
      rest = rest.slice(kind[0].length)
    } else if (rating && !effort) {
      const word = rating[1]
      effort = word.startsWith('запас')
        ? 'easy'
        : word.endsWith('отказ')
          ? 'failure'
          : word === 'дискомфорт'
            ? 'pain'
            : 'work'
      rest = rest.slice(rating[0].length)
    } else if (position) {
      const key = setupKeys[position[1] as keyof typeof setupKeys]
      const value = Number(position[2])
      if (value < 1 || value > 20 || setup[key] !== undefined) return { error: 'details' }
      setup[key] = value
      rest = rest.slice(position[0].length)
    } else if (handle && !setup.handle) {
      setup.handle = handle
      rest = rest.slice('рукоять '.length + handle.length)
    } else {
      return { error: 'details' }
    }
    rest = rest.replace(/^[ ,;]+/u, '')
  }
  return {
    draft: {
      stationId: station.id,
      kg,
      reps,
      effort: effort ?? 'work',
      setup,
      ...(warmup && { warmup }),
      ...(manualWeight && { manualWeight }),
    },
    station,
  }
}
