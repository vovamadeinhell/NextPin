import { e1rm, load, muscleNames } from '../domain/index.ts'
import { contribution } from '../domain/muscleVolume.ts'
import type { Diary, Muscle, Session } from '../model.ts'
import { stations } from '../state.ts'
import { geometry, type Side } from './geometry.ts'

export function workoutSummary(diary: Diary, sessions: Session[]) {
  const selected = new Set(sessions.map((session) => session.id))
  const equipment = new Map(stations(diary).map((station) => [station.id, station]))
  const records = new Set<string>()
  const muscles = new Map<Muscle, number>()
  const previous = new Map<string, number>()
  let tonnage = 0
  let sets = 0
  let warmups = 0

  for (const session of [...diary.sessions].sort((a, b) => a.startedAt - b.startedAt)) {
    const best = new Map<string, number>()
    const included = selected.has(session.id)
    for (const set of session.sets) {
      if (set.warmup) {
        if (included) warmups++
        continue
      }
      const station = equipment.get(set.stationId)
      if (!station) continue
      const weight = load(station, set.kg, set.bodyKg)
      if (set.effort !== 'pain') {
        const rm = e1rm(weight, set.reps)
        best.set(station.id, Math.max(best.get(station.id) ?? 0, rm))
      }
      if (!included) continue
      tonnage += set.reps * weight
      sets++
      for (const key of [station.primary, ...station.secondary]) {
        muscles.set(key, (muscles.get(key) ?? 0) + contribution(station, key))
      }
    }
    // A first visit establishes a baseline. A heavier set on the same visit
    // cannot beat that baseline until the session itself has ended.
    for (const [id, rm] of best) {
      const key = `${session.gymId ?? 'home'}:${id}`
      const old = previous.get(key)
      if (old !== undefined && rm > old + 1e-8 && included) records.add(key)
      if (session.endedAt) previous.set(key, Math.max(old ?? 0, rm))
    }
  }
  return { tonnage, records: records.size, sets, warmups, muscles }
}

const white = '#f8f7ff'
const muted = '#c0bfd8'
const purple = '#b8a3ff'
const mint = '#6cf6cd'

function muscleColor(amount: number, max: number) {
  if (!amount) return '#454662'
  if (amount >= max * 0.8) return mint
  return amount >= max / 2 ? '#b29aff' : '#8266d2'
}

function drawFigure(
  ctx: CanvasRenderingContext2D,
  side: Side,
  x: number,
  y: number,
  muscles: Map<Muscle, number>,
  max: number,
) {
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(0.54, 0.54)
  ctx.lineJoin = 'round'
  ctx.lineWidth = 2.25
  ctx.strokeStyle = '#121420'
  for (const direction of [1, -1]) {
    ctx.scale(direction, 1)
    for (const [region, data] of geometry[side]) {
      const path = new Path2D(data)
      ctx.fillStyle =
        region === 'structure' || region === 'tendon' ? '#41415a' : muscleColor(muscles.get(region) ?? 0, max)
      ctx.fill(path)
      ctx.stroke(path)
    }
  }
  ctx.restore()
}

function dayKey(d: Date) {
  return [d.getFullYear(), d.getMonth(), d.getDate()].join('-')
}

function render(diary: Diary, sessions: Session[], title: string) {
  if (!sessions.length) throw new Error('Нет тренировок для карточки.')
  const { records, tonnage, sets, warmups, muscles } = workoutSummary(diary, sessions)
  const ordered = [...sessions].sort((a, b) => a.startedAt - b.startedAt)
  const last = new Date(ordered[ordered.length - 1].startedAt)
  const canvas = document.createElement('canvas')
  canvas.width = 2160
  canvas.height = 2700
  const context = canvas.getContext('2d')
  if (!context) throw new Error('В этом браузере недоступна отрисовка PNG.')
  const ctx = context
  ctx.scale(2, 2)

  function label(
    text: string,
    x: number,
    y: number,
    size: number,
    color = white,
    weight = 600,
    width = 936,
    align: CanvasTextAlign = 'left',
  ) {
    ctx.font = `${weight} ${size}px "Inter", sans-serif`
    ctx.textAlign = align
    ctx.fillStyle = color
    if (ctx.measureText(text).width > width) {
      while (text && ctx.measureText(text + '…').width > width) text = text.slice(0, -1)
      text += '…'
    }
    ctx.fillText(text, x, y)
  }

  function rect(x: number, y: number, w: number, h: number, color: string, radius = 0) {
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, radius)
    ctx.fill()
  }

  rect(0, 0, 1080, 1350, '#0c0d17')
  const halo = ctx.createRadialGradient(960, 260, 0, 950, 250, 980)
  halo.addColorStop(0, '#7451c7')
  halo.addColorStop(0.4, '#392960')
  halo.addColorStop(1, '#12142100')
  ctx.fillStyle = halo
  ctx.fillRect(0, 0, 1080, 1350)
  ctx.strokeStyle = '#c2b1ff33'
  ctx.lineWidth = 1.6
  for (let i = 0; i < 13; i++) {
    ctx.beginPath()
    ctx.ellipse(1050, 270, 115 + i * 12, 280 + i * 19, 0.7, 0, Math.PI * 2)
    ctx.stroke()
  }
  label('NextPin', 72, 105, 44, white, 800)
  label('Right weight. Every set.', 1008, 102, 25, white, 500, 640, 'right')
  rect(72, 145, 936, 2, '#ffffff28')

  const dates = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
  label(dates.formatRange(new Date(ordered[0].startedAt), last), 72, 214, 29, muted)
  label(title, 72, 278, 50, white, 720)
  const volume = Math.round(tonnage).toLocaleString('ru-RU')
  label(volume, 65, 446, Math.min(156, 1250 / volume.length), mint, 780)
  label(warmups ? 'Тоннаж без разминки, кг' : 'Общий тоннаж, кг', 72, 498, 31, muted, 500)
  if (warmups) label('Разминочных подходов · ' + warmups, 1008, 498, 27, muted, 500, 490, 'right')

  for (const [i, [name, count]] of (
    [
      ['Тренировки', sessions.length],
      [warmups ? 'Рабочие подходы' : 'Подходы', sets],
      ['Рекорды e1RM', records],
    ] as const
  ).entries()) {
    label(count.toLocaleString('ru-RU'), 72 + i * 325, 609, 62, white, 720, 295)
    label(name, 72 + i * 325, 652, 29, muted, 500)
  }

  rect(72, 701, 936, 2, '#ffffff28')
  label('Подходы по мышцам', 72, 786, 37, white, 720)
  const top = [...muscles].sort((a, b) => b[1] - a[1]).slice(0, 4)
  const max = top[0]?.[1] ?? 1
  drawFigure(ctx, 'front', 700, 741, muscles, max)
  drawFigure(ctx, 'back', 908, 741, muscles, max)
  for (const [index, [muscle, count]] of top.entries()) {
    const y = 848 + index * 70
    label(muscleNames[muscle], 72, y, 27, white, 540, 370)
    label(count.toLocaleString('ru-RU'), 539, y, 27, muted, 580, 96, 'right')
    rect(72, y + 15, 467, 9, '#302e46', 5)
    rect(72, y + 15, (467 * count) / max, 9, muscleColor(count, max), 5)
  }
  if (!top.length) label('Нет рабочих подходов', 72, 848, 29, muted)
  rect(72, 1145, 936, 2, '#ffffff28')

  const days = new Set(
    diary.sessions
      .filter((session) => session.sets.length && (session.endedAt || selectedSession(session)))
      .map((session) => dayKey(new Date(session.startedAt))),
  )
  function selectedSession(session: Session) {
    return sessions.some((item) => item.id === session.id)
  }
  let activeDays = 0
  for (let i = 0; i < 28; i++) {
    const date = new Date(last)
    date.setDate(last.getDate() - 27 + i)
    const trained = days.has(dayKey(date))
    if (trained) activeDays++
    rect(72 + i * 33.75, 1245, 25, 38, trained ? purple : '#303045', 7)
  }
  label('Дни тренировок', 72, 1211, 31)
  label(`${activeDays} из 28`, 1008, 1211, 31, purple, 700, 330, 'right')
  return canvas
}

export async function shareSummary(diary: Diary, sessions: Session[], title: string): Promise<void> {
  await document.fonts.ready
  const canvas = render(diary, sessions, title)
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => (result ? resolve(result) : reject(new Error('Не удалось сохранить PNG.'))), 'image/png')
  })
  const file = new File([blob], 'NextPin.png', { type: 'image/png' })
  if (navigator.share && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ title, files: [file] })
      return
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
    }
  }
  const anchor = document.createElement('a')
  anchor.href = URL.createObjectURL(blob)
  anchor.download = file.name
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(anchor.href), 60_000)
}
