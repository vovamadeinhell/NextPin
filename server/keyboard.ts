import { randomUUID } from 'node:crypto'
import { baseWeight, effortNames, load, setupFields, substitutes, weights } from '../src/domain/index.ts'
import { forSet, manualAllowed, matrixSetting, matrixSettings, profileLabel } from '../src/domain/stack.ts'
import {
  effortSchema,
  type Diary,
  type Effort,
  type Goal,
  type Muscle,
  type Session,
  type Snapshot,
  type Station,
  type WorkoutSet,
} from '../src/model.ts'
import { goalFor, lastWorkout, nextExercise, previousWorkSet, repeatProgram, repRange } from '../src/programs.ts'
import { recommendation } from '../src/recommendation.ts'
import { active, bodyKg, canRemoveExercise, restDeadline, stations, stoppedForPain, type Action } from '../src/state.ts'
import type { ChatReply } from './chat.ts'
import { setCount, weightLabel, setupLabels } from './chatFormat.ts'
import { InvalidOperation, type Journal } from './store.ts'

const groups = {
  Грудь: ['chest'],
  Спина: ['lats', 'upperBack'],
  Плечи: ['frontDelt', 'sideDelt', 'rearDelt'],
  Руки: ['biceps', 'triceps'],
  Ноги: ['quads', 'hamstrings', 'adductors', 'calves'],
  Ягодицы: ['glutes'],
  Пресс: ['core'],
} satisfies Record<string, Muscle[]>
type Group = keyof typeof groups | 'В плане' | 'Недавние' | 'Мои тренажёры'
type Entry = {
  stationId: string
  kg: number
  reps: number
  effort: Effort
  trial?: boolean
  warmup?: boolean
  manualKg?: number
}
type Draft = Entry & { original?: Entry; setId?: string }
type Target =
  | { page: 'home' | 'undo' | 'remove' | 'finish' | 'end' }
  | { page: 'programs'; start?: number }
  | { page: 'preview'; programId?: string; start?: number }
  | { page: 'launch'; programId?: string }
  | { page: 'choose' }
  | { page: 'group'; group: Group; start?: number }
  | { page: 'removeList'; sessionId: string; start?: number }
  | { page: 'confirmRemoval' | 'removeExercise'; sessionId: string; stationId: string }
  | { page: 'select'; id: string }
  | { page: 'rest'; sessionId: string; setId: string; seconds: number }
  | { page: 'keypad'; draft: Draft; value: string; key?: string }
  | { page: 'edit' | 'weight' | 'reps' | 'effort' | 'swap' | 'log'; draft: Draft; start?: number }

const button = (text: string, target: Target) => ({ text, target })
type Row = ReturnType<typeof button>[]
const home = button('К тренировке', { page: 'home' })
const choose = button('Сменить упражнение', { page: 'choose' })
const painNotice = 'Из-за дискомфорта упражнение остановлено до конца тренировки. Выбери другое упражнение.'
export const stoppedExercise: ChatReply = {
  text: painNotice,
  rows: [[{ text: choose.text, callback: 'np:choose' }], [{ text: home.text, callback: 'np:home' }]],
}
const short = (name: string) => (Array.from(name).length > 40 ? Array.from(name).slice(0, 39).join('') + '…' : name)
const stale: ChatReply = {
  text: 'Кнопки устарели. Открой текущую тренировку и проверь последний подход.',
  notice: 'Кнопки уже обновились или устарели. Текущая тренировка доступна по /status.',
  rows: [[{ text: 'Текущая тренировка', callback: 'np:home' }]],
}

function chunks<T>(items: T[], size: number) {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(size * i, size * (i + 1)))
}

export function goalLabel(goal: Goal) {
  return `${setCount(goal.sets)} по ${repRange(goal)} повт. · отдых ${goal.rest} с`
}

export function noCounterweight(bodyKg: number) {
  return `На этой шкале нет противовеса меньше веса тела (${bodyKg} кг). Проверьте шкалу в разделе «Зал» и вес тела в замерах.`
}

export function settingText(station: Station, kg: number, manualWeight?: boolean) {
  if (manualWeight) return '\nВес указан вручную'
  const setting = matrixSetting(station, kg)
  if (!setting) {
    const label = profileLabel(station)
    return label ? '\n' + label : ''
  }
  const { pinLb, pinKg, dialLb, totalLb } = setting
  return `\nВсего · ${totalLb} lb\nШтырь ${pinLb} lb (${pinKg} кг) · Колесо ${dialLb ? '+' : ''}${dialLb} lb`
}

export function setLabel(station: Station, kg: number, reps: number, effort: Effort, manualWeight?: boolean) {
  return `${weightLabel(station, kg)} × ${reps}\nУсилие · ${effortNames[effort]}${settingText(station, kg, manualWeight)}`
}

function savedLabel(station: Station, set: WorkoutSet) {
  return setLabel(forSet(station, set), set.kg, set.reps, set.effort, set.manualWeight)
}

export function previousLabel(diary: Diary, station: Station) {
  const set = previousWorkSet(diary, station.id)
  return set && `В прошлый раз · ${savedLabel(station, set)}`
}

function removalRows(session: Session): Row[] {
  return session.stationIds.some((id) => canRemoveExercise(session, id))
    ? [[button('Убрать из плана', { page: 'removeList', sessionId: session.id })]]
    : []
}

const pageSize = 7
function pageButtons(start: number, count: number, target: (start: number) => Target) {
  const pages: Row = []
  if (start > 0) pages.push(button('‹ Назад', target(start - pageSize)))
  if (start + pageSize < count) pages.push(button('Ещё ›', target(start + pageSize)))
  return pages.length ? [pages] : []
}

// Only the server can mint an action. A Telegram callback carries a one-use
// handle and the index of a visible button, never workout data or a user ID.
function screen(db: Journal, user: number, revision: number, text: string, rows: Row[], showApp = false): ChatReply {
  // The start button must still work when the user returns the next day.
  // Navigation back to the workout can always reopen a fresh menu.
  const fixed = (t: Target) =>
    showApp &&
    (t.page === 'choose' || (t.page === 'programs' && !t.start) || (t.page === 'preview' && !t.programId && !t.start))
  const actions = rows
    .flat()
    .map((b) => b.target)
    .filter((t) => !fixed(t) && t.page !== 'home')
  const token = actions.length ? db.createDraft(user, revision, JSON.stringify(actions), 'keyboard') : undefined
  let index = 0
  return {
    text,
    showApp,
    rows: rows.map((row) =>
      row.map((b) => ({
        text: b.text,
        callback:
          fixed(b.target) || !token
            ? 'np:' + b.target.page
            : `np:${token}:${b.target.page === 'home' ? 'home' : index++}`,
      })),
    ),
  }
}

function summary(session: Session, equipment: Station[]) {
  const byId = new Map(equipment.map((s) => [s.id, s]))
  const working = session.sets.filter((set) => !set.warmup)
  const warmups = session.sets.length - working.length
  const total = working.reduce((sum, set) => sum + load(byId.get(set.stationId)!, set.kg, set.bodyKg) * set.reps, 0)
  const counts = warmups
    ? `${session.name}\nРабочие · ${setCount(working.length)}\nРазминка · ${setCount(warmups)}`
    : `${session.name} · ${setCount(working.length)}.`
  return counts + (working.length ? `\nОбъём · ${total.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} кг` : '')
}

export function dashboard(db: Journal, user: number, snapshot: Snapshot, notice?: string, saved = false): ChatReply {
  const { diary, revision } = snapshot
  const current = active(diary)
  const last = current?.sets.at(-1)
  const equipment = stations(diary)
  const station = last && equipment.find((s) => s.id === last.stationId)
  const stopped = last && stoppedForPain(current, last.stationId)
  const rows: Row[] = []
  const text = [notice || 'NextPin · Дневник тренировок']
  if (current) {
    if (!saved) text.push(summary(current, equipment))
    const counts = new Map<string, number>()
    for (const set of current.sets) {
      if (!set.warmup) counts.set(set.stationId, (counts.get(set.stationId) ?? 0) + 1)
    }
    const done = station && (counts.get(station.id) ?? 0) >= goalFor(current, station).sets
    let next: Station | undefined
    if (!last || stopped) {
      const nextId = current.stationIds.find((id) => {
        const goal = current.goals?.[id]
        return goal && !stoppedForPain(current, id) && (counts.get(id) ?? 0) < goal.sets
      })
      next = equipment.find((s) => s.id === nextId)
    } else if (station && done) next = nextExercise(current, station, equipment)
    if (next) {
      const grid = saved && !stopped ? weights(next, bodyKg(diary)) : []
      if (grid.length) {
        const { kg, reps } = recommendation(diary, current, next)
        const manual = !grid.includes(kg)
        text.push(`По плану · ${next.name}\n${weightLabel(next, kg)} × ${reps}${settingText(next, kg, manual)}`)
      }
      rows.push([button('Дальше · ' + short(next.name), { page: 'select', id: next.id })])
    }
    if (last && station) {
      if (!saved)
        text.push(`Последний подход${last.warmup ? ' · Разминка' : ''}\n${station.name} · ${savedLabel(station, last)}`)
      if (stopped) {
        if (!saved) text.push(painNotice)
      } else rows.push([button(done ? 'Дополнительный подход' : 'Ещё подход', { page: 'select', id: last.stationId })])
    }
  } else {
    if (!notice) text.push('Выбери программу или запиши подход кнопками прямо в чате.')
    rows.push([button('Мои программы', { page: 'programs' })])
    if (lastWorkout(diary)) rows.push([button('Повторить прошлую тренировку', { page: 'preview' })])
  }
  rows.push([saved || stopped ? choose : button('Записать подход', { page: 'choose' })])
  if (current) {
    if (current.stationIds.length > 1 && current.stationIds.some((id) => !stoppedForPain(current, id)))
      rows.push([button('Упражнения в плане', { page: 'group', group: 'В плане' })])
    rows.push(...removalRows(current))
    if (last) {
      const { id, stationId, kg, reps, effort, warmup } = last
      rows.push([
        button('Изменить последний подход', {
          page: 'edit',
          draft: { setId: id, stationId, kg, reps, effort, warmup },
        }),
      ])
      rows.push([button('Удалить последний подход', { page: 'undo' })])
    }
    rows.push([button(last ? 'Завершить' : 'Отменить пустую тренировку', { page: 'finish' })])
  }
  return screen(db, user, revision, text.join('\n\n'), rows, true)
}

export function voiceDraft(db: Journal, user: number, snapshot: Snapshot, draft: Draft): ChatReply {
  return render(db, user, snapshot, { page: 'edit', draft })
}

export function voiceNext(db: Journal, user: number, snapshot: Snapshot): ChatReply {
  const { diary } = snapshot
  const current = active(diary)
  if (current) {
    const ids = current.stationIds
    const lastId = current.sets.at(-1)?.stationId
    const index = lastId ? ids.indexOf(lastId) : -1
    const equipment = stations(diary)
    for (let offset = 1; offset <= ids.length; offset++) {
      const id = ids[(index + offset) % ids.length]
      if (id === lastId || diary.hidden.includes(id) || stoppedForPain(current, id)) continue
      const station = equipment.find((s) => s.id === id)
      if (!station) continue
      const done = current.sets.filter((set) => !set.warmup && set.stationId === id).length
      if (done < goalFor(current, station).sets) return render(db, user, snapshot, { page: 'select', id })
    }
  }
  return dashboard(
    db,
    user,
    snapshot,
    current
      ? 'В плане нет другого доступного упражнения с оставшимися подходами.'
      : 'Сначала начни тренировку по программе или выбери упражнение.',
  )
}

const clock = (seconds: number) => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')

export function voiceRest(db: Journal, user: number, snapshot: Snapshot, seconds: number): ChatReply {
  const current = active(snapshot.diary)
  const last = current?.sets.at(-1)
  if (!current || !last || restDeadline(snapshot.diary) <= Date.now())
    return dashboard(db, user, snapshot, 'Сейчас нет активного отдыха. Поставь таймер после записи подхода.')
  return screen(
    db,
    user,
    snapshot.revision,
    'Отдых · ' + clock(seconds) + '\nЗаменить текущий таймер? Отсчёт начнётся после подтверждения.',
    [
      [button('Запустить таймер', { page: 'rest', sessionId: current.id, setId: last.id, seconds })],
      [button('Отмена', { page: 'home' })],
    ],
  )
}

// A guessed name must be confirmed separately before showing the save button.
export function voiceChoices(
  db: Journal,
  user: number,
  revision: number,
  text: string,
  options: { name: string; draft: Entry }[],
) {
  return screen(db, user, revision, text, [
    ...options.map(({ name, draft }) => [button(short(name), { page: 'edit', draft })]),
    [choose, home],
  ])
}

export function tap(db: Journal, user: number, callback: string): ChatReply {
  const snapshot = db.read(user)
  if (callback === 'np:home') return dashboard(db, user, snapshot)
  if (callback === 'np:choose') return render(db, user, snapshot, { page: 'choose' })
  if (callback === 'np:programs') return render(db, user, snapshot, { page: 'programs' })
  if (callback === 'np:preview') return render(db, user, snapshot, { page: 'preview' })
  const match = /^np:(k[a-f0-9]{32}):(home|\d{1,2})$/.exec(callback)
  const token = match?.[1]
  const json = token && db.takeKeyboard(user, token, snapshot.revision)
  if (match?.[2] === 'home') return dashboard(db, user, snapshot)
  const target: Target | undefined = json ? JSON.parse(json)[Number(match![2])] : undefined
  return target ? render(db, user, snapshot, target, token) : stale
}

function render(db: Journal, user: number, snapshot: Snapshot, target: Target, token?: string): ChatReply {
  const { diary, revision } = snapshot
  const menu = (text: string, rows: Row[], showApp = false) => screen(db, user, revision, text, rows, showApp)
  const current = active(diary)
  const last = current?.sets.at(-1)
  const equipment = stations(diary)
  const available = equipment.filter((s) => !diary.hidden.includes(s.id))
  const body = bodyKg(diary)

  function save(action: Action, text?: string, logged = false) {
    if (!token) return stale
    try {
      const result = db.commit(user, { operationId: 'inline_' + token, revision, action })
      if (result.status !== 200) return stale
      if (action.type === 'startProgram' || action.type === 'repeatLast') {
        const first = active(result.snapshot.diary)!.stationIds[0]
        return render(db, user, result.snapshot, { page: 'select', id: first })
      }
      return dashboard(db, user, result.snapshot, text, logged)
    } catch (error) {
      if (error instanceof InvalidOperation) return stale
      throw error
    }
  }

  switch (target.page) {
    case 'home':
      return dashboard(db, user, snapshot)
    case 'rest': {
      const { sessionId, setId, seconds } = target
      if (current?.id !== sessionId || last?.id !== setId) return stale
      const now = Date.now()
      if (restDeadline(diary) <= now) return dashboard(db, user, snapshot, 'Отдых уже завершён.')
      const until = now + seconds * 1000
      return save({ type: 'adjustRest', sessionId, setId, until }, 'Таймер запущен · ' + clock(seconds))
    }
    case 'programs':
    case 'preview':
    case 'launch': {
      if (current) return dashboard(db, user, snapshot, 'Сначала заверши текущую тренировку.')
      const programs = diary.programs ?? []
      if (target.page === 'programs') {
        if (!programs.length)
          return menu(
            'Создай первую программу в NextPin. Открой «Зал» → «Мои программы», затем вернись в чат.',
            [[home]],
            true,
          )
        const start = target.start ?? 0
        const rows = programs
          .slice(start, start + pageSize)
          .map((p) => [button(short(p.name), { page: 'preview', programId: p.id })])
        return menu('Мои программы\nВыбери программу, чтобы посмотреть упражнения.', [
          ...rows,
          ...pageButtons(start, programs.length, (start) => ({ page: 'programs', start })),
          [home],
        ])
      }
      const { programId } = target
      const past = !programId && lastWorkout(diary)
      const program = past ? repeatProgram(past, equipment) : programs.find((p) => p.id === programId)
      if (!program) return stale
      const hidden = program.exercises.find((item) => diary.hidden.includes(item.stationId))
      if (target.page === 'launch') {
        if (hidden) return stale
        const sessionId = randomUUID()
        const at = Date.now()
        return save(
          programId ? { type: 'startProgram', programId, sessionId, at } : { type: 'repeatLast', sessionId, at },
        )
      }
      const start = target.start ?? 0
      const byId = new Map(equipment.map((s) => [s.id, s.name]))
      const lines = program.exercises
        .slice(start, start + pageSize)
        .map((goal, i) => `${start + i + 1}. ${byId.get(goal.stationId)}\n${goalLabel(goal)}`)
      const rows = pageButtons(start, program.exercises.length, (start) => ({ page: 'preview', programId, start }))
      if (hidden) {
        lines.push(`В зале скрыт тренажёр «${byId.get(hidden.stationId)}». Верни его в разделе «Зал» перед стартом.`)
      } else rows.push([button('Начать тренировку', { page: 'launch', programId })])
      if (programId) {
        const offset = Math.floor(programs.indexOf(program) / pageSize) * pageSize
        rows.push([button('К программам', { page: 'programs', start: offset })])
      }
      rows.push([home])
      return menu([program.name, ...lines].join('\n\n'), rows, !!hidden)
    }
    case 'choose':
    case 'group': {
      const buckets = new Map<Group, Station[]>()
      const selectable = available.filter((s) => !stoppedForPain(current, s.id))
      const byId = new Map(selectable.map((s) => [s.id, s]))
      const fromIds = (ids: string[]) => ids.flatMap((id) => byId.get(id) ?? [])
      const plan = fromIds(current?.stationIds ?? [])
      if (plan.length) buckets.set('В плане', plan)
      const recent = new Set<string>()
      for (let i = diary.sessions.length - 1; i >= 0 && recent.size < 7; i--) {
        const sets = diary.sessions[i].sets
        for (let j = sets.length - 1; j >= 0 && recent.size < 7; j--)
          if (byId.has(sets[j].stationId)) recent.add(sets[j].stationId)
      }
      if (recent.size) buckets.set('Недавние', fromIds([...recent]))
      for (const key of Object.keys(groups) as (keyof typeof groups)[]) {
        const muscles: Muscle[] = groups[key]
        const list = selectable.filter((s) => muscles.includes(s.primary))
        if (list.length) buckets.set(key, list)
      }
      const custom = diary.custom.filter((s) => byId.has(s.id))
      if (custom.length) buckets.set('Мои тренажёры', custom)
      if (!available.length) return menu('В зале нет доступных тренажёров. Верни их в разделе «Зал».', [[home]], true)
      if (!selectable.length)
        return menu('Во всех доступных упражнениях отмечен дискомфорт. Можно завершить тренировку.', [
          [button('Завершить', { page: 'finish' })],
          [home],
        ])
      if (target.page === 'choose') {
        const items = [...buckets.keys()].map((group) => button(group, { page: 'group', group }))
        return menu('Выбери группу мышц или список упражнений.', [...chunks(items, 2), [home]])
      }
      const { group, start = 0 } = target
      const list = buckets.get(group) ?? []
      const rows = list.slice(start, start + pageSize).map((s) => [button(short(s.name), { page: 'select', id: s.id })])
      rows.push(...pageButtons(start, list.length, (start) => ({ page: 'group', group, start })))
      if (group === 'В плане' && current) rows.push(...removalRows(current))
      rows.push([button('К группам', { page: 'choose' }), home])
      const counter = list.length > pageSize ? ` · ${1 + start / pageSize} из ${Math.ceil(list.length / pageSize)}` : ''
      return menu(`${group}${counter}\nВыбери упражнение.`, rows)
    }
    case 'finish':
      if (!current) return stale
      return menu(
        last
          ? `Завершить тренировку?\n\n${summary(current, equipment)}`
          : 'Отменить пустую тренировку? В дневнике она не сохранится.',
        [[button(last ? 'Да, завершить' : 'Да, отменить', { page: 'end' })], [home]],
      )
    case 'end':
      if (!current) return stale
      return save(
        { type: 'finish', sessionId: current.id, at: Date.now() },
        last ? `Тренировка завершена ✓\n${summary(current, equipment)}` : 'Пустая тренировка отменена.',
      )
    case 'undo': {
      if (!last) return stale
      const s = equipment.find((s) => s.id === last.stationId)!
      return menu(`Удалить последний подход?\n\n${last.warmup ? 'Разминка · ' : ''}${s.name}\n${savedLabel(s, last)}`, [
        [button('Да, удалить', { page: 'remove' }), button('Оставить', { page: 'home' })],
      ])
    }
    case 'remove': {
      if (!last || !current) return stale
      const empty = canRemoveExercise({ ...current, sets: current.sets.slice(0, -1) }, last.stationId)
      const hint = empty
        ? `\nУпражнение «${equipment.find((s) => s.id === last.stationId)!.name}» осталось без подходов. Нажми «Убрать из плана», чтобы исключить его из этой тренировки.`
        : ''
      return save({ type: 'remove', sessionId: current.id, setId: last.id }, 'Последний подход удалён.' + hint)
    }
    case 'removeList':
    case 'confirmRemoval':
    case 'removeExercise': {
      if (!current || current.id !== target.sessionId) return stale
      const sessionId = current.id
      if (target.page === 'removeList') {
        const ids = current.stationIds.filter((id) => canRemoveExercise(current, id))
        const start = target.start ?? 0
        if (start < 0 || start >= ids.length) return stale
        const byId = new Map(equipment.map((s) => [s.id, s.name]))
        const rows = ids
          .slice(start, start + pageSize)
          .map((stationId) => [button(short(byId.get(stationId)!), { page: 'confirmRemoval', sessionId, stationId })])
        rows.push(...pageButtons(start, ids.length, (start) => ({ page: 'removeList', sessionId, start })), [home])
        return menu('Убрать из плана\nВыбери упражнение без подходов. Изменится только текущая тренировка.', rows)
      }
      const { stationId } = target
      if (!canRemoveExercise(current, stationId)) return stale
      const name = equipment.find((s) => s.id === stationId)!.name
      if (target.page === 'confirmRemoval') {
        return menu(`Убрать «${name}» из плана текущей тренировки?\nЛичная программа останется без изменений.`, [
          [
            button('Да, убрать', { page: 'removeExercise', sessionId, stationId }),
            button('Оставить', { page: 'home' }),
          ],
        ])
      }
      return save(
        { type: 'removeExercise', sessionId, stationId },
        `Упражнение «${name}» убрано из плана текущей тренировки.`,
      )
    }
  }

  const stationId = target.page === 'select' ? target.id : target.draft.stationId
  const setId = target.page === 'select' ? undefined : target.draft.setId
  if (setId && (!last || last.id !== setId || last.stationId !== stationId || target.page === 'swap')) return stale
  const configured = (setId ? equipment : available).find((s) => s.id === stationId)
  if (!configured) return stale
  // Corrections use the original scale and body measurement, including a manually entered weight.
  const station = setId ? forSet(configured, last!) : configured
  if (stoppedForPain(current, station.id) && !setId) return stoppedExercise
  const setBody = setId ? last!.bodyKg : body
  const scale = weights(station, setBody)
  const previous = current?.sets.filter((s) => s.stationId === stationId && !s.warmup && s.id !== setId) ?? []
  let draft: Draft
  if (target.page === 'select') {
    const { kg, reps } = recommendation(diary, current, station)
    draft = { stationId, kg, reps, effort: 'work' }
    if (!scale.includes(kg) && manualAllowed(station, kg, body)) draft.manualKg = kg
  } else draft = target.draft
  const manualKg = draft.manualKg ?? (setId && last?.manualWeight && !scale.includes(last.kg) ? last.kg : undefined)
  const grid = manualKg === undefined ? scale : [...scale, manualKg].sort((a, b) => a - b)
  const emptyAssist = !grid.length && station.equipmentType === 'bodyweight_assisted' && setBody > 0
  const keypad = button('Ввести вес, кг', { page: 'keypad', draft, value: '' })
  if (!grid.length && !(emptyAssist && target.page === 'keypad')) {
    if (emptyAssist) return menu(noCounterweight(setBody), [[keypad], [choose], [home]], true)
    return menu(
      'Для этого упражнения укажи вес тела в «Дневник → Замеры» или выбери другое упражнение.',
      [[choose], [home]],
      true,
    )
  }
  const { kg, reps, effort, warmup } = draft
  // Swapping several times still replaces the original plan slot. Browsing
  // alternatives never changes the diary until the new set is confirmed.
  const replace =
    draft.original && current?.stationIds.includes(draft.original.stationId) ? draft.original.stationId : undefined
  const planned = current?.goals?.[replace ?? stationId]
  const goal = planned ?? goalFor(current, station)
  const position = previous.length + 1
  const count = planned && position <= goal.sets ? `${position} из ${goal.sets}` : String(position)
  const index = grid.indexOf(kg)
  if (index < 0 && !emptyAssist) return stale
  const edit = (label: string, values: Partial<Draft> = {}) =>
    button(label, { page: 'edit', draft: { ...draft, ...values } })
  const back = edit('Назад к подходу')
  const manualWeight = kg === manualKg
  const matrix = matrixSetting(station, kg)
  const positions = matrix ? matrixSettings(station).filter((v) => scale.includes(v.kg)) : []
  const pins = matrix ? positions.filter((v) => v.dialLb === matrix.dialLb) : []
  const line = `${station.name}\n${setLabel(station, kg, reps, effort, manualWeight)}`
  const title = warmup ? 'Разминка' : 'Подход ' + count
  switch (target.page) {
    case 'keypad': {
      let { value } = target
      const key = target.key
      let error = ''
      if (key === 'Применить') {
        const next = Number(value.replace(',', '.'))
        if (!value) error = 'Введите вес.'
        else if (manualAllowed(station, next, setBody)) {
          const updated = { ...draft, kg: next, manualKg: scale.includes(next) ? undefined : next }
          return render(db, user, snapshot, { page: 'edit', draft: updated })
        } else if (station.equipmentType === 'bodyweight_assisted') {
          error = `Противовес должен быть больше нуля и меньше ${setBody} кг.`
        } else if (next > 1500) error = 'Максимальный вес — 1500 кг.'
        else if (['plate_loaded', 'barbell', 'smith'].includes(station.equipmentType)) {
          error = `Минимальный вес с учётом базы — ${baseWeight(station)} кг.`
        } else error = 'Вес должен быть больше нуля.'
      } else if (key === '⌫') value = value.slice(0, -1)
      else if (key === ',') {
        if (value.includes(',')) error = 'Запятая уже есть.'
        else value = (value || '0') + ','
      } else if (key) {
        if (/^\d{4}$/.test(value)) error = 'Максимальный вес — 1500 кг.'
        else if (/,\d{2}$/.test(value)) error = 'Можно ввести два знака после запятой.'
        else value = (value === '0' ? '' : value) + key
      }
      const press = (key: string) => button(key, { page: 'keypad', draft, value, key })
      const text = [
        station.name,
        emptyAssist ? `Противовес меньше ${setBody} кг` : `Сейчас · ${weightLabel(station, kg)}`,
        `Новый вес · ${value || '—'} кг`,
        error,
      ]
      return menu(text.filter(Boolean).join('\n'), [
        ...chunks(['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', '⌫'].map(press), 3),
        [edit('Отмена'), press('Применить')],
      ])
    }
    case 'log': {
      if (setId) {
        if (!current) return stale
        return save(
          {
            type: 'editSet',
            sessionId: current.id,
            setId,
            kg,
            reps,
            effort,
            warmup,
            ...(manualWeight && { manualWeight }),
          },
          `Исправлено ✓ · ${title}\n${line}` + (effort === 'pain' ? '\n\n' + painNotice : ''),
          true,
        )
      }
      const set = {
        stationId,
        kg,
        reps,
        effort,
        ...(warmup && { warmup }),
        ...(manualWeight && { manualWeight }),
        bodyKg: body,
        at: Date.now(),
        id: randomUUID(),
      }
      const action = { type: 'log', set, sessionId: current?.id ?? randomUUID(), replace } as const
      const note = effort === 'pain' ? 'Прерви упражнение и выбери замену без дискомфорта.' : `Отдых · ${goal.rest} с`
      return save(action, `Записано ✓ · ${title}\n${line}\n\n${note}`, true)
    }
    case 'swap': {
      const alternatives = substitutes(diary, station, kg, body)
      const original = draft.original ?? draft
      const rows = alternatives
        .filter(({ station: s }) => s.id !== original.stationId)
        .map(({ station: s, kg, trial }) => [
          edit(`${short(s.name)} · ${weightLabel(s, kg)}`, {
            stationId: s.id,
            kg,
            manualKg: undefined,
            trial,
            effort: 'work',
            original,
          }),
        ])
      if (draft.original) rows.push([button('Исходный вариант', { page: 'edit', draft: draft.original })])
      return menu(rows.length ? 'Выбери замену и проверь вес перед записью.' : 'Нет доступных аналогов в зале.', [
        ...rows,
        [back],
        [choose],
      ])
    }
    case 'effort':
      return menu('Сколько сил осталось после подхода?', [
        ...chunks(
          effortSchema.options.map((v) => edit((effort === v ? '✓ ' : '') + effortNames[v], { effort: v })),
          2,
        ),
        [back],
      ])
    case 'weight':
    case 'reps': {
      const weight = target.page === 'weight'
      const selectPin = weight && pins.length > 0
      const values = selectPin ? pins.map((v) => v.kg) : weight ? grid : Array.from({ length: 100 }, (_, i) => i + 1)
      const selected = weight ? values.indexOf(kg) : reps - 1
      const label = (i: number) => String(selectPin ? pins[i].pinLb : values[i])
      const size = 12
      const start = target.start ?? Math.floor(selected / size) * size
      const items = values
        .slice(start, start + size)
        .map((v, i) => edit((start + i === selected ? '✓ ' : '') + label(start + i), weight ? { kg: v } : { reps: v }))
      const pages: Row = []
      const jump = (offset: number) =>
        button(label(offset) + '–' + label(Math.min(values.length - 1, offset + size - 1)), {
          page: target.page,
          draft,
          start: offset,
        })
      if (start > 0) pages.push(jump(start - size))
      if (start + size < values.length) pages.push(jump(start + size))
      const heading = selectPin
        ? 'Выбери положение штыря в lb. Настройка колеса сохранится.'
        : weight
          ? 'Выбери вес в кг'
          : 'Выбери число повторов'
      const rows = [...chunks(items, 3), ...(pages.length ? [pages] : [])]
      if (weight) rows.push([keypad])
      return menu(heading + '\n\n' + line, [...rows, [back]])
    }
    default: {
      const weightRow: Row = []
      const wheel: Row = []
      const repsRow: Row = []
      if (matrix) {
        const i = pins.findIndex((v) => v.kg === kg)
        const lower = pins[i - 1]
        const higher = pins[i + 1]
        if (lower) weightRow.push(edit('−' + (matrix.pinLb - lower.pinLb) + ' lb', { kg: lower.kg }))
        weightRow.push(button(`Штырь ${matrix.pinLb} lb ▾`, { page: 'weight', draft }))
        if (higher) weightRow.push(edit('+' + (higher.pinLb - matrix.pinLb) + ' lb', { kg: higher.kg }))
        for (const v of positions) {
          if (v.pinLb !== matrix.pinLb) continue
          const label = (v.kg === kg ? '✓ ' : '') + (v.dialLb ? '+' : '') + v.dialLb + ' lb'
          wheel.push(edit(label, { kg: v.kg }))
        }
      } else {
        const delta = (v: number) => Number(Math.abs(v - kg).toFixed(2)) + ' кг'
        if (index > 0) weightRow.push(edit('−' + delta(grid[index - 1]), { kg: grid[index - 1] }))
        weightRow.push(button(kg + ' кг ▾', { page: 'weight', draft }))
        if (index + 1 < grid.length) weightRow.push(edit('+' + delta(grid[index + 1]), { kg: grid[index + 1] }))
      }
      if (reps > 1) repsRow.push(edit('−1', { reps: reps - 1 }))
      repsRow.push(button(reps + ' повт. ▾', { page: 'reps', draft }))
      if (reps < 100) repsRow.push(edit('+1', { reps: reps + 1 }))
      const setup = diary.setups[station.id]
      const saved = setup
        ? setupFields(station)
            .filter((key) => setup[key] !== undefined)
            .map((key) => setupLabels[key] + ' ' + setup[key])
            .join(' · ')
        : ''
      const heading = setId ? 'Изменить · ' + title : draft.trial && !warmup ? 'Пристрелочный подход' : title
      const plan = planned && current && `${current.name} · ${goalLabel(goal)}`
      const more = setId
        ? [[button('Отмена', { page: 'home' })]]
        : [[button('Тренажёр занят', { page: 'swap', draft }), choose], [home]]
      return menu([plan, heading, line, previousLabel(diary, station), saved].filter(Boolean).join('\n'), [
        [
          edit((warmup ? '' : '✓ ') + 'Рабочий подход', { warmup: false }),
          edit((warmup ? '✓ ' : '') + 'Разминка', { warmup: true }),
        ],
        weightRow,
        ...(wheel.length ? [wheel] : []),
        repsRow,
        [button('Усилие · ' + effortNames[effort] + ' ▾', { page: 'effort', draft })],
        [button(setId ? 'Сохранить изменения' : 'Записать', { page: 'log', draft })],
        ...more,
      ])
    }
  }
}
