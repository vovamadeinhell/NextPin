import type { Diary, Session, WorkoutSet } from '../model.ts'
import { catalog, handles, programs } from './catalog.ts'
import { resistanceScale } from './equipment.ts'

const day = 86_400_000
const minute = 60_000
const daysAgo = [
  68, 65, 62, 60, 58, 55, 53, 51, 48, 46, 44, 41, 39, 37, 34, 32, 30, 27, 25, 23, 20, 18, 16, 13, 11, 7, 4, 1,
]
const routine = [0, 1, 5, 0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 5, 0, 1]
const targets: Record<string, number> = {
  'chest-press': 60,
  pulldown: 57.5,
  'plate-row': 65,
  'shoulder-press': 35,
  triceps: 37.5,
  'leg-press': 180,
  'plate-press': 65,
  'db-press': 22,
  assisted: 30,
  squat: 80,
  bridge: 95,
  'horizontal-leg': 110,
}

export function seed(now = Date.now()): Diary {
  const measurements = [78.8, 79.1, 79, 79.4, 79.2, 79.8, 80.1, 80, 80.5, 80.3, 80.6].map((bodyKg, index) => ({
    at: now - Math.max(0.5, 69 - 7 * index) * day,
    bodyKg,
    muscleKg: [35.4, 35.6, 35.6, 35.9, 35.8, 36, 36.2, 36.4, 36.6, 36.5, 36.8][index],
    fatPct: [18.1, 18, 18.2, 17.9, 17.9, 17.6, 17.7, 17.5, 17.6, 17.4, 17.3][index],
  }))
  const sessions: Session[] = daysAgo.map((days, index) => {
    const plan = programs[routine[index]]
    const startedAt = now - days * day + ((index % 3) - 1) * 75 * minute
    const bodyKg = measurements.findLast((m) => m.at <= startedAt)!.bodyKg
    const sets: WorkoutSet[] = []
    let elapsed = 4 * minute
    for (const [slot, stationId] of plan.stationIds.entries()) {
      const station = catalog.find((item) => item.id === stationId)!
      const scale = resistanceScale(station, bodyKg)
      const target = targets[stationId] ?? station.defaultKg
      const stepsBack = Math.floor(days / 13)
      const start = Math.max(0, scale.indexOf(target) - stepsBack)
      const count = slot < 2 && index % 3 === 0 ? 4 : 3
      const top = 10 + ((index + slot) % 3)
      for (let i = 0; i < count; i++) {
        const warmup = i === 0 && count === 4
        const failure = !warmup && i === count - 1 && (index + slot) % 11 === 0
        sets.push({
          id: `s${index}-${slot}-${i}`,
          stationId,
          kg: scale[warmup ? Math.max(0, start - 2) : start],
          reps: warmup ? 12 : failure ? 8 : top - Math.floor(i * 0.75),
          ...(warmup && { warmup }),
          effort: warmup || (i === 0 && top === 12) ? 'easy' : failure ? 'failure' : 'work',
          at: startedAt + elapsed,
          bodyKg,
        })
        elapsed += (station.rest + 35 + (index % 5) * 3) * 1000
      }
      elapsed += 2 * minute
    }
    return {
      id: 'demo-' + index,
      name: plan.name,
      stationIds: [...plan.stationIds],
      sets,
      startedAt,
      endedAt: startedAt + elapsed,
    }
  })
  const startedAt = now - 9 * minute
  const current = { stationId: 'chest-press', bodyKg: measurements.at(-1)!.bodyKg }
  sessions.push({
    id: 'demo-now',
    name: programs[0].name,
    stationIds: [...programs[0].stationIds],
    startedAt,
    sets: [
      { ...current, id: 'active-1', kg: 55, reps: 12, effort: 'easy', at: startedAt + 3 * minute },
      { ...current, id: 'active-2', kg: 60, reps: 10, effort: 'work', at: startedAt + 7 * minute },
    ],
  })
  return {
    measurements,
    sessions,
    hidden: [],
    custom: [],
    aiConsent: false,
    setups: {
      'chest-press': { seat: 4, back: 2 },
      pulldown: { seat: 3, pad: 4, handle: handles[1] },
      'plate-row': { seat: 4, angle: 2 },
      'shoulder-press': { seat: 5, back: 3 },
      triceps: { seat: 4, pad: 3 },
      'leg-press': { back: 2, angle: 3 },
      'leg-curl': { seat: 3, pad: 4 },
      'plate-press': { seat: 4 },
      'db-press': { angle: 2 },
      crossover: { pulley: 11, handle: handles[3] },
      rope: { pulley: 18, handle: handles[0] },
    },
  }
}
