import type { Diary, Session } from '../src/model.ts'
import { stations } from '../src/state.ts'
import { reviewExercises } from '../src/domain/review.ts'
import { goalFor } from '../src/programs.ts'
import { load } from '../src/domain/equipment.ts'
import { label } from './review-text.ts'
import { setLabel } from './session-facts.ts'

type Review = ReturnType<typeof reviewExercises>[number]
export const noComparison = 'В этом зале пока нет предыдущего рабочего подхода для сравнения.'

function difference(value: number, unit = '') {
  const amount = Math.abs(value).toLocaleString('ru-RU', { maximumFractionDigits: 2 })
  return amount === '0' ? 'без изменений' : (value > 0 ? '+' : '−') + amount + unit
}

export function progressAnswer({ station, previous, last }: Review, detail: string) {
  if (!previous) return noComparison
  const loadChange = difference(last.loadKg - previous.loadKg, ' кг')
  return [
    label(station) + ' · последние рабочие подходы',
    setLabel(station, previous) + ' → ' + setLabel(station, last),
    'Нагрузка ' + loadChange + ' · Повторы ' + difference(last.reps - previous.reps),
    detail,
  ].join('\n')
}

function comparison({ last, previous }: Review) {
  if (!previous) return 'В доступной истории пока нет предыдущего рабочего подхода в этом упражнении.'
  const delta = last.loadKg - previous.loadKg
  const reps = last.reps - previous.reps
  if (Math.abs(delta) < 1e-6) {
    if (!reps) return 'Нагрузка и повторы в последнем рабочем подходе такие же, как в прошлый раз.'
    return 'При той же нагрузке в последнем рабочем подходе стало ' + (reps > 0 ? 'больше' : 'меньше') + ' повторов.'
  }
  return (
    'По сравнению с прошлым занятием нагрузка в последнем рабочем подходе ' +
    (delta > 0 ? 'выше' : 'ниже') +
    ', ' +
    (!reps ? 'повторов столько же.' : reps > 0 ? 'повторов больше.' : 'повторов меньше.')
  )
}

export function outline(session: Session, review: Review) {
  const { station, last, next } = review
  const working = session.sets.filter((s) => s.stationId === station.id && !s.warmup)
  const end = working.at(-1)!
  const goal = goalFor(session, station)
  const effort =
    end.effort === 'failure'
      ? 'Последний рабочий подход был до отказа.'
      : end.effort === 'easy'
        ? 'В последнем рабочем подходе остался запас повторов.'
        : working.some((set) => set.effort === 'failure')
          ? 'До последнего подхода уже был подход до отказа.'
          : 'Все рабочие подходы прошли без отметки об отказе.'
  const plan =
    working.length < goal.sets
      ? 'Рабочих подходов меньше, чем было запланировано.'
      : last.reps < goal.minReps
        ? 'Последний подход ниже целевого диапазона повторов.'
        : 'План по числу рабочих подходов выполнен.'
  let advice = 'Сохраните нагрузку и ориентируйтесь на целевой диапазон повторов.'
  if (!next) advice = 'Выберите замену без дискомфорта.'
  else if (last.reps < goal.minReps) advice = 'Снизьте нагрузку или выберите более лёгкое упражнение.'
  else if (end.effort === 'failure') advice = 'В следующий раз оставьте запас повторов.'
  else if (JSON.stringify(end.stackProfile) !== JSON.stringify(station.stackProfile))
    advice = 'После смены шкалы сверьте вес с отметками тренажёра.'
  else if (
    load(station, next.kg, end.bodyKg) > last.loadKg + 1e-6 &&
    working.length >= goal.sets &&
    working.slice(-goal.sets).every((set) => set.reps >= goal.maxReps && set.kg === last.kg && set.effort !== 'failure')
  )
    advice = 'Верхняя граница повторов достигнута во всех целевых подходах. Проверьте следующий шаг нагрузки в плане.'
  else if (end.manualWeight) advice = 'Вес указан вручную. Сверьте следующий доступный шаг с тренажёром.'
  else if (next.reps > last.reps) advice = 'Сначала попробуйте добавить повтор с тем же весом в пределах цели.'
  // Compact, unit-free context for the CPU model. Calculations stay in NextPin.
  const delta = (n: number) => (n > 0 ? '+' : n < 0 ? '-' : '=')
  const trend = review.previous
    ? 'вес' + delta(last.loadKg - review.previous.loadKg) + ' повт' + delta(last.reps - review.previous.reps)
    : 'новое'
  const marker = end.effort === 'failure' ? 'отказ' : end.effort === 'easy' ? 'запас' : 'рабочий'
  const status = working.length < goal.sets || last.reps < goal.minReps ? 'ниже цели' : 'план выполнен'
  return { effort, plan, advice, progress: comparison(review), brief: [trend, status, marker].join(' ') }
}

// The cloud ranks observations. Only the application renders the selected
// weights, directions of change and guidance. No model prose reaches the card.
export function reviewOptions(diary: Diary, sessionIds: string[], focus: 'summary' | 'progress' | 'next') {
  const session = diary.sessions.find((s) => s.id === sessionIds[0])!
  const local = (answer: string) => ({ provider: 'nextpin' as const, answer, sourceSessionIds: [session.id] })
  const pain = session.sets.find((set) => set.effort === 'pain')
  if (pain) {
    const station = stations(diary).find((s) => s.id === pain.stationId)!
    return local(label(station) + '. Отмечен дискомфорт. Прервите упражнение и выберите замену без дискомфорта.')
  }
  if (!session.sets.some((set) => !set.warmup))
    return local('Записана только разминка. Для сравнения нужны рабочие подходы.')

  const visible = new Set(session.sets.slice(-36).map((set) => set.stationId))
  const reviews = reviewExercises(diary, session)
    .filter((item) => visible.has(item.station.id))
    .map((item) =>
      item.previous && !sessionIds.includes(item.previous.sessionId) ? { ...item, previous: undefined } : item,
    )
    .filter((item) => focus !== 'progress' || item.previous)
    .sort((a, b) => Number(!!b.previous) - Number(!!a.previous))
    .slice(0, 10)
  if (!reviews.length) return local(noComparison)

  const choices = reviews.flatMap((review) => {
    const { station, last, previous, reason, next } = review
    const { plan, effort, progress } = outline(session, review)
    if (focus === 'progress')
      return [plan, effort].map((detail) => ({
        answer: progressAnswer(review, detail),
        previousId: previous?.sessionId,
      }))
    const current = setLabel(station, last)
    const title = label(station) + '. '
    const comparison =
      previous && focus !== 'next'
        ? setLabel(station, previous) + ' → ' + current + '. ' + progress
        : 'Последний рабочий подход — ' + current + '.'
    const guidance =
      focus === 'next' && next
        ? 'Ориентир на следующую тренировку — ' + setLabel(station, next) + '. ' + reason
        : reason
    return [plan, effort].map((detail) => ({
      answer: title + [comparison, detail, guidance].join(' '),
      previousId: previous?.sessionId,
    }))
  })
  const labels = choices.map((choice, i) => ({ key: String.fromCharCode(65 + i), idea: choice.answer }))
  return {
    labels,
    choose(key: string) {
      return choices[labels.findIndex((entry) => entry.key === key)]
    },
  }
}
