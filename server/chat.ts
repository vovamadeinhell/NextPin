import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  dashboard,
  goalLabel,
  noCounterweight,
  previousLabel,
  setLabel,
  settingText,
  stoppedExercise,
  tap,
} from './keyboard.ts'
import { weightLabel, setupLabels } from './chatFormat.ts'
import type { Setup } from '../src/model.ts'
import { active, bodyKg, stations, stoppedForPain } from '../src/state.ts'
import { goalFor } from '../src/programs.ts'
import { recommendation } from '../src/recommendation.ts'
import { setupFields, substitutes, weights } from '../src/domain/index.ts'
import { parseSet, type ParseIssue } from '../src/domain/quickParse.ts'
import { InvalidOperation, type Journal } from './store.ts'

export const chatSchema = z.union([
  z.strictObject({ text: z.string().trim().min(1).max(1000) }),
  z.strictObject({ callback: z.string().min(1).max(64) }),
])
export type ChatInput = z.infer<typeof chatSchema>
type Button = { text: string; callback: string }
export type ChatReply = { text: string; buttons?: Button[]; rows?: Button[][]; showApp?: boolean; notice?: string }

const stale = {
  text: 'Черновик устарел или подход уже записан. Проверьте дневник и при необходимости отправьте строку заново.',
}
const example = 'Например, «верхний блок 57.5 кг × 10 рабочий сиденье 4» или «жим ногами 180 на 12 запас 2».'
export function explain(issue: Exclude<ParseIssue, { error: 'stopped' }>, showExamples: boolean): string {
  switch (issue.error) {
    case 'incomplete':
      return `Укажите вес и повторы. Например, «${issue.name} ${issue.kg}×10».`
    case 'format':
      return 'Напишите название упражнения, вес и повторы.' + (showExamples ? ' ' + example : '')
    case 'unknown':
      return 'Не нашёл упражнение в вашем зале. Проверьте название в разделе «Зал».'
    case 'ambiguous':
      return 'Под это название подходят несколько упражнений. Укажите полное название из раздела «Зал».'
    case 'reps':
      return 'Укажите целое число повторов от 1 до 100.'
    case 'details':
      return 'Проверьте усилие и настройки после повторов. Можно отправить только упражнение, вес и повторы.'
    case 'body':
      return 'Для этого упражнения сначала укажите вес тела в разделе «Дневник» → «Замеры».'
    case 'counterweight':
      return noCounterweight(issue.bodyKg)
    case 'pounds':
      return 'Для этого тренажёра укажите вес в кг. Чтобы вводить фунты, выберите в разделе «Зал» шкалу с отметками lb.'
    case 'weight': {
      const { value, unit, grid, manual } = issue
      const lower = grid.findLast((v) => v < value)
      const upper = grid.find((v) => v > value)
      const reason = `Вес ${value} ${unit} недоступен на выбранной шкале.`
      const hint = manual ? ` Для ручной записи добавьте «кг» после веса, например «${value} кг × 10».` : ''
      if (!grid.length) return reason + hint
      if (lower === undefined) return `${reason} Минимальный вес для этого упражнения — ${upper} ${unit}.${hint}`
      if (upper === undefined) return `${reason} Максимальный вес для этого упражнения — ${lower} ${unit}.${hint}`
      return `${reason} Ближайшие доступные веса — ${lower} и ${upper} ${unit}.${hint}`
    }
  }
}

export function chat(db: Journal, user: number, input: ChatInput): ChatReply {
  if ('callback' in input && input.callback.startsWith('np:')) return tap(db, user, input.callback)
  if ('text' in input && /^\/(start|help|status)\b/.test(input.text)) {
    const help = input.text.startsWith('/help')
    const snapshot = db.read(user)
    const idle = input.text === '/status' && !active(snapshot.diary)
    return dashboard(
      db,
      user,
      snapshot,
      help
        ? 'Выбери упражнение и настрой вес и повторы. Нажми на вес или штырь, чтобы выбрать из списка или набрать число через «Ввести вес, кг». Для разминки нажми «Разминка», затем «Записать». Усилие выбирается отдельно. «Запас 2+» означает, что оставалось как минимум два повтора. Последний подход можно исправить до завершения тренировки.\n\nНа стеке со шкалой в фунтах выбери положение штыря и добавку на колесе. В тексте укажи lb для фунтов или кг для ручной записи веса вне шкалы.\n\nМожно написать или сказать «жим лёжа 60 на 8». Для турника и брусьев сначала укажи вес тела в замерах. «Подтягивания 8 раз» — свой вес, «подтягивания плюс 10 на 8» — дополнительно 10 кг. «Брусья 20 на 8» или «брусья в гравитроне 20 на 8» — противовес 20 кг.'
        : idle
          ? 'Активной тренировки пока нет.'
          : undefined,
    )
  }
  const { diary, revision } = db.read(user)
  const workout = active(diary)
  const match = 'callback' in input && /^(save|swap|pick):([a-f0-9]{32}):([0-4])$/.exec(input.callback)
  const text = 'text' in input ? input.text : match && db.getDraft(user, match[2], revision)
  if (!text) return stale

  const available = stations(diary).filter((s) => !diary.hidden.includes(s.id))
  const body = bodyKg(diary)
  const result = parseSet(text, available, body, (id) => stoppedForPain(workout, id))
  if ('error' in result) {
    if (result.error === 'stopped') return stoppedExercise
    const showExamples = !workout?.sets.some((set) => set.effort === 'pain')
    return { text: explain(result, showExamples), rows: [[{ text: 'Выбрать упражнение', callback: 'np:choose' }]] }
  }
  const { draft: parsed, station: source } = result

  const token = match ? match[2] : db.createDraft(user, revision, text)
  const index = match ? Number(match[3]) : 0
  const variants = [{ station: source, kg: parsed.kg, trial: false }, ...substitutes(diary, source, parsed.kg, body)]
  if (match && match[1] === 'swap') {
    return {
      text:
        variants.length > 1
          ? 'Выберите замену и проверьте вес перед записью.'
          : 'В вашем зале нет доступных аналогов. Можно вернуться к исходному подходу.',
      buttons: variants.map(({ station, kg }, i) => ({
        text: `${i ? station.name : 'Исходный вариант'} · ${weightLabel(station, kg)}`,
        callback: `pick:${token}:${i}`,
      })),
    }
  }
  const choice = variants[index]
  if (!choice) return stale
  const { station, kg, trial } = choice
  const { reps, effort, warmup } = parsed
  const manualWeight = !index && parsed.manualWeight
  const replace = index && workout?.stationIds.includes(source.id) ? source.id : undefined
  const planned = workout?.goals?.[replace ?? station.id]
  const goal = planned ?? goalFor(workout, station)
  const setup = { ...diary.setups[station.id], ...(index ? {} : parsed.setup) }
  const summary = `${warmup ? 'Разминка · ' : ''}${station.name}\n${setLabel(station, kg, reps, effort, manualWeight)}`
  if (!match || match[1] !== 'save') {
    const fields = setupFields(station)
    // Keep explicitly typed adjustments visible even for a nonstandard machine.
    const settings = Object.entries(setup)
      .filter(([key]) => fields.includes(key as keyof Setup) || (!index && key in parsed.setup))
      .map(([key, v]) => `${setupLabels[key as keyof Setup]} ${v}`)
      .join(' · ')
    return {
      text: [
        trial ? 'Пристрелочный' : 'Черновик',
        summary,
        previousLabel(diary, station),
        planned && goalLabel(goal),
        settings,
      ]
        .filter(Boolean)
        .join('\n'),
      buttons: [
        { text: 'Сохранить', callback: `save:${token}:${index}` },
        { text: 'Тренажёр занят', callback: `swap:${token}:${index}` },
      ],
    }
  }

  const set = {
    id: randomUUID(),
    stationId: station.id,
    kg,
    reps,
    effort,
    ...(warmup && { warmup }),
    ...(manualWeight && { manualWeight }),
    at: Date.now(),
    bodyKg: body,
  }
  try {
    const result = db.commit(user, {
      operationId: 'bot_' + token,
      revision,
      action: { type: 'log', set, sessionId: workout?.id ?? randomUUID(), setup, replace },
    })
    if (result.status !== 200) return stale
    const current = active(result.snapshot.diary)!
    const sets = current.sets.filter((s) => s.stationId === station.id && !s.warmup)
    const next = recommendation(result.snapshot.diary, current, station)
    const grid = weights(station, body)
    const loading = next.kg === kg ? '' : settingText(station, next.kg, !grid.includes(next.kg))
    const suggestion =
      effort === 'pain'
        ? next.reason
        : planned && sets.length >= goal.sets
          ? `План по упражнению выполнен. Отдых ${goal.rest} с.`
          : !grid.length && !next.kg
            ? noCounterweight(body)
            : warmup
              ? `Отдых ${goal.rest} с. Далее рабочий подход · ${weightLabel(station, next.kg)} × ${next.reps}.${loading}`
              : `Отдых ${goal.rest} с. Далее ${weightLabel(station, next.kg)} × ${next.reps}. ${next.reason}${loading}`
    return dashboard(db, user, result.snapshot, `Записано\n${summary}\n${suggestion}`, true)
  } catch (error) {
    if (error instanceof InvalidOperation) return stale
    throw error
  }
}
