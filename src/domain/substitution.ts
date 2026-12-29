import type { Diary, Station, EquipmentType, WorkoutSet } from '../model.ts'
import { exerciseStations } from './stack.ts'
import { floorLoad, load } from './equipment.ts'
import { contribution } from './muscleVolume.ts'
import { painCeiling } from './progression.ts'

// Conservative initial estimates only. Personal working loads override this table.
const factor: Record<EquipmentType, number> = {
  stack: 1,
  cable: 0.9,
  plate_loaded: 0.95,
  smith: 0.9,
  barbell: 0.85,
  dumbbell: 0.75,
  bodyweight_assisted: 0.85,
  bodyweight_plus: 0.85,
}

export function substitutes(diary: Diary, source: Station, kg: number, bodyKg: number) {
  const stations = exerciseStations(diary)
  const byId = new Map(stations.map((s) => [s.id, s]))
  const active = diary.sessions.find((s) => !s.endedAt)
  const blocked = new Set([source.id, ...diary.hidden, ...(active?.stationIds ?? [])])
  for (const item of active?.sets ?? []) if (item.effort === 'pain') blocked.add(item.stationId)
  const ceiling = painCeiling(source, active?.sets ?? []) * 0.9
  const effective =
    active?.sets.reduce(
      (sum, item) => (item.warmup ? sum : sum + contribution(byId.get(item.stationId), source.primary)),
      0,
    ) ?? 0
  const fatigue = 1 - Math.min(0.18, 0.025 * effective)
  const prior = new Map<string, WorkoutSet>()
  const template = source.templateId ?? source.id
  const assisted =
    template === 'parallel-dips' ? 'dips' : template === 'pull-up' || template === 'chin-up' ? 'assisted' : undefined
  const gymId = active ? (active.gymId ?? 'home') : (diary.gym?.id ?? 'home')
  for (const session of diary.sessions) {
    if ((session.gymId ?? 'home') !== gymId) continue
    for (const set of session.sets) {
      if (set.warmup || set.effort === 'pain') continue
      if ((prior.get(set.stationId)?.at ?? 0) < set.at) prior.set(set.stationId, set)
    }
  }
  return stations
    .filter(
      (target) => !blocked.has(target.id) && target.primary === source.primary && target.movement === source.movement,
    )
    .flatMap((station) => {
      const known = prior.get(station.id)
      const ratio = Math.min(1, factor[station.equipmentType] / factor[source.equipmentType])
      const target = known
        ? load(station, known.kg, known.bodyKg) * (known.effort === 'failure' ? 0.9 : 1)
        : load(source, kg, bodyKg) * 0.9 * ratio
      // A bare bar heavier than the target is not a viable alternative.
      // Body weight is a diary convention, not a starting barbell load.
      const cap =
        !known && source.equipmentType === 'bodyweight_plus' && !station.equipmentType.startsWith('bodyweight')
          ? load(station, station.defaultKg, bodyKg)
          : Infinity
      const setting = floorLoad(station, bodyKg, Math.min(cap, Math.min(ceiling, target) * fatigue))
      return setting === undefined ? [] : [{ station, kg: setting, trial: !known }]
    })
    .sort(
      (a, b) =>
        Number(a.trial) - Number(b.trial) || Number(b.station.id === assisted) - Number(a.station.id === assisted),
    )
    .slice(0, 4)
}
