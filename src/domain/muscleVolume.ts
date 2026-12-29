import type { Diary, Muscle, Station } from '../model.ts'
import { catalog, muscleNames } from './catalog.ts'

export function contribution(station: Station | undefined, muscle: Muscle) {
  return station?.primary === muscle ? 1 : station?.secondary.includes(muscle) ? 0.5 : 0
}

const hour = 3_600_000
type Stats = { sets: number; freshness: number }

export function muscleVolume(diary: Diary, now = Date.now()): Record<Muscle, Stats> {
  const stations = new Map([...catalog, ...diary.custom].map((s) => [s.id, s]))
  const stats = Object.fromEntries(
    Object.keys(muscleNames).map((muscle) => [muscle, { sets: 0, freshness: 100 }]),
  ) as Record<Muscle, Stats>
  for (const session of diary.sessions) {
    for (const set of session.sets) {
      if (set.warmup) continue
      const age = (now - set.at) / hour
      if (age < 0 || age >= 168) continue
      const station = stations.get(set.stationId)
      if (!station) continue
      for (const muscle of [station.primary, ...station.secondary]) {
        const weight = contribution(station, muscle)
        const entry = stats[muscle]
        entry.sets += weight
        entry.freshness -= 12.5 * weight * Math.max(0, 1 - age / 72)
      }
    }
  }
  for (const entry of Object.values(stats)) entry.freshness = Math.max(0, Math.round(entry.freshness))
  return stats
}
