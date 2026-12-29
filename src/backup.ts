import type { Diary } from './model.ts'
import { validateDiary } from './state.ts'

// Each CSV record has a typed JSON payload for lossless export of optional fields.
// JSON escapes newlines, so a record always occupies one physical line.
export function encode(diary: Diary, format: 'csv' | 'json') {
  if (format === 'json') return JSON.stringify(diary, null, 2)
  const rows = ['type,sessionId,stationId,kg,reps,data']
  function record(
    type: string,
    value: unknown,
    session = '',
    station = '',
    kg: number | '' = '',
    reps: number | '' = '',
  ) {
    rows.push([type, session, station, kg, reps, '"' + JSON.stringify(value).replaceAll('"', '""') + '"'].join(','))
  }
  const { sessions, measurements, ...settings } = diary
  record('settings', settings)
  for (const m of measurements) record('measurement', m, '', '', m.bodyKg)
  for (const { sets, ...s } of sessions) {
    record('session', s, s.id)
    for (const set of sets) record('set', set, s.id, set.stationId, set.kg, set.reps)
  }
  return '\ufeff' + rows.join('\r\n')
}
export function decode(data: string): Diary {
  const text = data.trim()
  if (text.startsWith('{')) return validateDiary(JSON.parse(text))
  const [header, ...rows] = text.split(/\r?\n/)
  const fail = (): never => {
    throw new Error('Некорректная копия NextPin')
  }
  if (header !== 'type,sessionId,stationId,kg,reps,data') fail()
  let settings: unknown
  const sessions: { id: string; sets: unknown[] }[] = []
  const measurements: unknown[] = []
  for (const line of rows) {
    const [, type, session, station, kg, reps, raw] =
      /^(\w+),([\w-]*),([\w-]*),([\d.]*),(\d*),"(.*)"$/su.exec(line) ?? fail()
    const json = raw.replaceAll('""', '"')
    if (json.replaceAll('"', '""') !== raw) fail()
    const payload: unknown = JSON.parse(json)
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return fail()
    const fields = payload as Record<string, unknown>
    const last = sessions.at(-1)
    // Never silently discard edits to visible columns that conflict with the payload.
    if (type === 'settings' && !settings && !session && !station && !kg && !reps) settings = payload
    else if (type === 'measurement' && !session && !station && !reps && kg === String(fields.bodyKg))
      measurements.push(payload)
    else if (type === 'session' && session === fields.id && !station && !kg && !reps && !('sets' in fields)) {
      sessions.push({ ...payload, id: session, sets: [] })
    } else if (
      type === 'set' &&
      last &&
      last.id === session &&
      station === fields.stationId &&
      kg === String(fields.kg) &&
      reps === String(fields.reps)
    ) {
      last.sets.push(payload)
    } else fail()
  }
  if (!settings || typeof settings !== 'object') return fail()
  return validateDiary({ ...settings, sessions, measurements })
}
