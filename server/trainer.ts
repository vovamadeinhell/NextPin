import type { Diary, Program } from '../src/model.ts'
import { stations } from '../src/state.ts'
import { coachPlan, defaultCoach, weeklyReport } from '../src/domain/coach.ts'
import { muscleNames } from '../src/domain/catalog.ts'
import { deloadSuggestion } from '../src/domain/trainingTrend.ts'
import { InvalidModelAnswer, withModel, type Completion } from './local-model.ts'

type Choice = { answer: string; plan?: Program[] }
export type Task = { coach: 'week' | 'plan' | 'prepare'; programId?: string }
const goalNames = { strength: 'Сила', growth: 'Рост мышц', fitness: 'Общая форма' }

// Models rank bounded alternatives. They never author station ids, set counts or weights.
export function trainerContext(diary: Diary, task: Task, now = Date.now()) {
  const profile = diary.coach ?? defaultCoach
  const { coach } = task
  const sessions = diary.sessions
    .filter(
      (s) =>
        s.endedAt &&
        s.endedAt <= now &&
        s.sets.some((set) => !set.warmup) &&
        (coach !== 'week' || s.endedAt > now - 14 * 86400000),
    )
    .sort((a, b) => b.endedAt! - a.endedAt!)
    .slice(0, 10)
  if (!sessions.length) return
  // Limit individual sessions shared with the model, never the weekly totals shown in the diary.
  const { current, previous, most, least } = weeklyReport(diary, now)
  const choices: Choice[] = []
  const catalog = new Map(stations(diary).map((s) => [s.id, s]))
  const planned = diary.programs?.find((p) => p.id === task.programId)
  const name = (id: string) => muscleNames[catalog.get(id)!.primary]
  const goal = goalNames[profile.goal]
  const focus = profile.focus && muscleNames[profile.focus]
  const lighter = (diary.deloadUntil ?? 0) > now
  const failed = sessions[0]?.sets.filter((s) => !s.warmup && s.effort === 'failure').length ?? 0
  const pain = sessions[0]?.sets.some((s) => s.effort === 'pain')
  if (coach === 'plan') {
    const normal = coachPlan(diary, profile, now)
    if (!normal.length || normal.some((p) => !p.exercises.length)) return
    const reduced = normal.map((p) => ({
      ...p,
      exercises: p.exercises.map((item) => ({ ...item, sets: Math.max(1, item.sets - 1) })),
    }))
    if (!lighter)
      choices.push({
        answer: 'План под цель «' + goal + '». Сначала идут приоритетные движения, затем дополнительные упражнения.',
        plan: normal,
      })
    choices.push({
      answer:
        'Уменьшенный объём. В каждом упражнении на один подход меньше, чем в базовом плане. Оставляйте запас повторов.',
      plan: reduced,
    })
    const neglected = least.find(
      (group) =>
        !profile.focus &&
        !lighter &&
        normal.some((p) => p.exercises.some((item) => catalog.get(item.stationId)?.primary === group)),
    )
    if (neglected) {
      const priority = coachPlan(diary, { ...profile, focus: neglected }, now)
      choices.push({
        answer:
          'На этой неделе у группы «' +
          muscleNames[neglected] +
          '» было мало нагрузки. В подходящие дни она стоит в начале занятия.',
        plan: priority,
      })
    }
  } else if (coach === 'prepare') {
    if (!planned || planned.exercises.some((item) => diary.hidden.includes(item.stationId))) return
    const ids = planned.exercises.map((x) => x.stationId)
    const last = sessions.find((s) => s.sets.some((set) => ids.includes(set.stationId)))
    if (last?.sets.some((set) => set.effort === 'pain' && ids.includes(set.stationId))) {
      choices.push({
        answer:
          'В прошлый раз в плане было упражнение с дискомфортом. Проверьте список и замените это движение перед стартом.',
      })
    } else {
      const familiar = last?.sets.find((set) => !set.warmup && ids.includes(set.stationId))
      if (familiar)
        choices.push({
          answer:
            'На группе «' +
            name(familiar.stationId) +
            '» сравните первый рабочий подход с прошлым занятием. Сначала проверьте технику и запас повторов.',
        })
      else
        choices.push({
          answer:
            'По этому плану мало недавних записей. Начните с запаса повторов и отметьте усилие, чтобы уточнить следующие веса.',
        })
      choices.push({
        answer:
          'Начните с разминки. Для первого движения на группу «' +
          name(ids[0]) +
          '» сверьте вес на тренажёре с ориентиром в плане.',
      })
      if (failed || lighter)
        choices.push({
          answer:
            'Оставьте запас повторов и не добавляйте нагрузку сверх ориентира. Сравните усилие с прошлой тренировкой.',
        })
      if (profile.focus && ids.some((id) => name(id) === focus))
        choices.push({
          answer:
            'Ваша приоритетная группа — «' +
            focus +
            '». Оцените качество повторов в первом рабочем подходе и запишите усилие.',
        })
    }
  } else {
    if (!current.sets) return
    if (most.length)
      choices.push({
        answer:
          'Больше всего нагрузки за неделю получила группа «' +
          muscleNames[most[0]] +
          '». Сверьте её объём с целью и планом следующей недели.',
      })
    if (least.length)
      choices.push({
        answer:
          'У группы «' +
          muscleNames[least[0]] +
          '» было мало нагрузки. Проверьте, есть ли упражнения на неё в вашей программе.',
      })
    choices.push({
      answer: previous.sets
        ? 'Сравните повторы на тех же станциях. По одному тоннажу нельзя оценить изменение силы.'
        : 'Для сравнения нужна ещё одна неделя с рабочими подходами. Пока ориентируйтесь на усилие.',
    })
    if (lighter || deloadSuggestion(diary, now))
      choices.push({
        answer:
          'Просмотрите рекомендации облегчённой недели. Сохраните запас повторов и отмечайте усилие после подходов.',
      })
  }
  const labels = choices.map((c, i) => ({ key: String.fromCharCode(65 + i), idea: c.answer }))
  const summary = {
    goal,
    focus,
    minutes: profile.minutes,
    days: profile.days,
    task: coach,
    lightWeek: lighter,
    failures: failed,
    discomfort: !!pain,
    week: [previous.sets, current.sets],
    most: most.map((m) => muscleNames[m]),
    least: least.map((m) => muscleNames[m]),
    groups: (planned ? [planned] : (choices[0].plan ?? [])).map((p) =>
      p.exercises.slice(0, 8).map((x) => name(x.stationId)),
    ),
  }
  return {
    sessions,
    summary,
    labels,
    choose(key: string) {
      const i = labels.findIndex((row) => row.key === key)
      const choice = choices[i]
      if (!choice) return
      return {
        ...choice,
        answer: (pain ? 'В последней тренировке был дискомфорт. Исключите болезненное движение. ' : '') + choice.answer,
      }
    },
  }
}
export type TrainerContext = NonNullable<ReturnType<typeof trainerContext>>
export async function localTrainer(context: TrainerContext, complete: Completion) {
  const keys = context.labels.map((l) => l.key)
  const grammar = 'root ::= ' + keys.map((k) => JSON.stringify(k)).join(' | ')
  const { goal, focus, week, lightWeek, failures, discomfort, minutes, days } = context.summary
  const prompt = [
    '<|im_start|>system',
    'Тренер. Выбери самый уместный вариант. Ответь буквой.<|im_end|>',
    '<|im_start|>user',
    [
      goal,
      focus,
      days + ' дн.',
      minutes + ' мин.',
      'Подходы ' + week.join(' → '),
      'Отказы ' + failures,
      discomfort && 'Дискомфорт',
      lightWeek && 'Облегчённая неделя',
    ]
      .filter(Boolean)
      .join('. '),
    ...context.labels.map((l) => l.key + ' ' + l.idea.split('. ')[0]),
    '<|im_end|>',
    '<|im_start|>assistant',
    '<think>',
    '',
    '</think>',
    '',
    '',
  ].join('\n')
  const key = await withModel('qwen', () => complete(prompt, grammar))
  const selected = context.choose(key.trim())
  if (!selected) throw new InvalidModelAnswer()
  return { ...selected, sourceSessionIds: context.sessions.map((s) => s.id), provider: 'qwen' as const }
}
