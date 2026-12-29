import { expect, it } from 'vitest'
import { decode, encode } from '../src/backup.ts'
import { catalog } from '../src/domain/catalog.ts'
import type { Diary } from '../src/model.ts'
import { active, allGyms, apply, currentGym, emptyDiary, stations, validateDiary, type Action } from '../src/state.ts'

const stationId = 'chest-press'
const gym = { id: 'near', name: 'У дома' }
const create = { type: 'createGym', gym } as const
const home = { type: 'switchGym', gymId: 'home' } as const
const other = { type: 'switchGym', gymId: gym.id } as const
const setup = { seat: 6, back: 2 }
const photo = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2Q=='
const custom = { ...catalog[0], id: 'custom-press', name: 'У окна' }
const profile = { kind: 'labels' as const, labels: [12.5, 25, 37.5, 50] }
const log = {
  type: 'log',
  sessionId: 'visit',
  set: { id: 'one', at: 100, kg: 40, reps: 10, bodyKg: 0, effort: 'work', stationId },
} as const

function prepared(): Diary {
  let d = apply(emptyDiary(), { type: 'custom', station: custom })
  d = apply(d, { type: 'stackProfile', stationId, profile })
  d = apply(d, { type: 'setup', stationId, setup })
  d = apply(d, { type: 'hide', stationId: 'pulldown', hidden: true })
  d = apply(d, { type: 'favorite', stationId, value: true })
  d = apply(d, { type: 'photo', stationId, gymId: 'home', value: photo })
  d = apply(d, { type: 'measure', value: { at: 1, bodyKg: 80 } })
  return apply(d, { type: 'renameGym', name: 'У работы' })
}

it('независимые настройки залов сохраняются в обоих направлениях, станция пользователя видна только в своём зале', () => {
  const old = prepared()
  let d = apply(old, create)
  expect(currentGym(d)).toEqual(gym)
  expect(d.setups).toEqual({})
  expect(d.photos).toBeUndefined()
  expect(d.favorites).toBeUndefined()
  expect(d.hidden).toEqual([custom.id])
  expect(stations(d).find((s) => s.id === stationId)?.stackProfile).toBeUndefined()
  expect(d.measurements).toEqual(old.measurements)
  d = apply(d, { type: 'setup', stationId, setup: { seat: 1 } })
  d = apply(d, { type: 'custom', station: { ...custom, id: 'custom-near' } })
  d = apply(d, { type: 'favorite', stationId: 'pulldown', value: true })
  d = apply(d, home)
  expect(currentGym(d)).toEqual({ id: 'home', name: 'У работы' })
  expect(d.setups).toEqual(old.setups)
  expect(d.photos).toEqual(old.photos)
  expect(d.favorites).toEqual(old.favorites)
  expect(d.hidden).toEqual(['pulldown', 'custom-near'])
  expect(old.hidden).toEqual(['pulldown'])
  expect(stations(d).find((s) => s.id === stationId)?.stackProfile).toEqual(profile)
  const restored = apply(validateDiary(d), other)
  expect(restored.setups[stationId]).toEqual({ seat: 1 })
  expect(restored.favorites).toEqual(['pulldown'])
  expect(restored.photos).toBeUndefined()
})

it('отклоняет результат обработки фото из предыдущего зала, неверный формат и превышение общей квоты на миниатюры', () => {
  const d = apply(prepared(), create)
  const add = { type: 'photo', stationId, gymId: gym.id, value: photo } as const
  expect(() => apply(d, { ...add, gymId: 'home' })).toThrow()
  for (const value of ['https://example.invalid/01.jpg', 'data:image/svg+xml;base64,QQ==', photo + 'A'.repeat(50000)]) {
    expect(() => apply(d, { ...add, value })).toThrow()
  }
  const noPhoto = apply(apply(d, add), { ...add, value: null })
  expect(noPhoto.photos).toEqual({})
  expect(apply(noPhoto, home).photos?.[stationId]).toBe(photo)
  const value = 'data:image/jpeg;base64,/9j/' + 'A'.repeat(49000)
  const photos = Object.fromEntries(catalog.slice(0, 24).map((s) => [s.id, value]))
  const full = apply(validateDiary({ ...emptyDiary(), photos }), create)
  expect(() => apply(full, { ...add, value })).toThrow(/места для фото/)
  expect(() => validateDiary({ ...full, photos: { [stationId]: value } })).toThrow(/места для фото/)
})

it('назначает зал и облегчённую неделю по сохранённому профилю, блокирует смену до завершения тренировки', () => {
  const base = apply(apply(emptyDiary(), create), { type: 'deload', until: 500 })
  const start: Action = {
    type: 'start',
    session: {
      id: 'visit',
      name: 'Верх',
      startedAt: 100,
      stationIds: [stationId],
      sets: [],
      gymId: 'fake',
      deload: false,
    },
  }
  for (const d of [apply(base, log), apply(base, start)]) {
    expect(active(d)).toMatchObject({ gymId: gym.id, deload: true })
    expect(() => apply(d, home)).toThrow(/Завершите тренировку/)
    expect(() => apply(d, { type: 'createGym', gym: { id: 'third', name: 'Третий' } })).toThrow(/Завершите тренировку/)
    expect(() => validateDiary({ ...d, sessions: [{ ...active(d), gymId: 'home' }] })).toThrow()
  }
  const finished = apply(apply(base, log), { type: 'finish', sessionId: 'visit', at: 501 })
  const switched = apply(finished, home)
  const repeated = apply(switched, { type: 'repeatLast', sessionId: 'again', at: 502 })
  expect(active(repeated)?.gymId).toBe('home')
  expect(active(repeated)?.deload).toBeUndefined()
  expect(repeated.sessions[0].gymId).toBe(gym.id)
})

it.each(['json', 'csv'] as const)(
  'сохраняет залы и снимки в %s, старый формат открывается, импорт не даёт согласие',
  (format) => {
    const legacy = decode(encode(emptyDiary(), format))
    expect(allGyms(legacy)).toEqual([{ id: 'home', name: 'Основной зал' }])
    const d = apply(apply(prepared(), create), log)
    const backup = decode(encode({ ...d, aiConsent: true, weeklyReport: true, restNotifications: true }, format))
    const imported = apply(emptyDiary(), { type: 'import', diary: backup })
    expect(imported).toEqual(d)
    expect(active(imported)?.gymId).toBe(gym.id)
    const restored = apply(apply(imported, { type: 'finish', sessionId: 'visit', at: 102 }), home)
    expect(restored.photos?.[stationId]).toBe(photo)
    expect(restored.favorites).toEqual([stationId])
    expect(restored.stackProfiles?.[stationId]).toEqual(profile)
  },
)

it('проверяет уникальность названия, ограничения числа залов и ссылки на тренажёры во всех залах', () => {
  let d = apply(emptyDiary(), create)
  expect(() => apply(d, { type: 'renameGym', name: 'основной зал' })).toThrow()
  expect(() => apply(d, { type: 'createGym', gym: { name: ' У ДОМА ', id: 'third' } })).toThrow()
  expect(() => apply(d, { type: 'createGym', gym: { name: 'Новый', id: 'home' } })).toThrow()
  expect(() => apply(d, { type: 'switchGym', gymId: 'unknown' })).toThrow()
  expect(() => validateDiary({ ...d, otherGyms: [] })).toThrow()
  expect(() => validateDiary({ ...d, otherGyms: [{ ...d.otherGyms![0], favorites: ['unknown'] }] })).toThrow()
  expect(() => validateDiary({ ...d, favorites: ['pulldown', 'pulldown'] })).toThrow()
  for (let i = 0; i < 8; i++) d = apply(d, { type: 'createGym', gym: { name: 'Зал ' + i, id: 'gym' + i } })
  expect(allGyms(validateDiary(d))).toHaveLength(10)
  expect(() => apply(d, { type: 'createGym', gym: { name: 'Ещё один', id: 'more' } })).toThrow(/десяти/)
})

it('Qwen сопоставляет силу и застой только на той же станции выбранного зала', async () => {
  const { localReview } = await import('../server/qwen.ts')
  const day = 86_400_000
  let d = emptyDiary()
  for (let i = 1; i <= 4; i++) {
    if (i === 4) d = apply(d, create)
    const sessionId = 'visit-' + i
    const at = i * 7 * day
    d = apply(d, { ...log, sessionId, set: { ...log.set, at, id: 'set-' + i } })
    d = apply(d, { type: 'finish', sessionId, at: at + 60000 })
  }
  d = apply({ ...d, aiConsent: true }, home)
  const id = 'visit-4'
  const progress = await localReview(d, { sessionId: id, focus: 'progress' }, async () =>
    JSON.stringify(['A', 'динамика', 'цель']),
  )
  expect(progress.sourceSessionIds).toEqual([id])
  expect(progress.answer).toContain('нет предыдущего рабочего подхода')
  const plateau = await localReview(d, { sessionId: id, text: 'Есть ли застой?' }, async () =>
    JSON.stringify(['A', 'застой', 'цель']),
  )
  expect(plateau.sourceSessionIds).toEqual([id])
  expect(plateau.answer).toContain('мало сопоставимых данных')
})
