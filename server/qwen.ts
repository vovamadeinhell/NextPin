import type { Diary } from '../src/model.ts'
import { stations } from '../src/state.ts'
import { noComparison, outline, progressAnswer } from './review-options.ts'
import { clean, label, matches, words } from './review-text.ts'
import { reviewExercises } from '../src/domain/review.ts'
import { exerciseStats } from '../src/domain/statistics.ts'
import { InvalidModelAnswer, withModel, type Completion } from './local-model.ts'

type Query = { sessionId?: string; focus?: 'summary' | 'progress' | 'next'; text?: string }
const topics = ['итог', 'динамика', 'план', 'усилие', 'застой', 'другое'] as const
const focus = { summary: 'итог', progress: 'динамика', next: 'план' } as const
type Topic = (typeof topics)[number]

function requestedTopics(query: Query): readonly Topic[] {
  if (!query.text) return [focus[query.focus ?? 'summary']]
  const q = words(query.text)
  if (/засто|плато/.test(q)) return ['застой']
  if (/следующ|добав|увелич|повыс|дальше/.test(q)) return ['план']
  if (/прогресс|измен|сравн|динамик/.test(q)) return ['динамика']
  return topics
}

// Constrained decoding: only a choice among verified exercise/analysis pairs.
// Never show raw generated text or accept weights, tool calls or IDs from a model.
async function select(complete: Completion, query: Query, options: readonly Topic[], descriptions: string[]) {
  const keys = descriptions.map((_, i) => 'ABCDEF'[i])
  const pairs = keys.flatMap((key, i) =>
    options.flatMap((topic) =>
      ['цель', 'усилие'].map((detail) => ({ i, topic, detail, json: JSON.stringify([key, topic, detail]) })),
    ),
  )
  const grammar = 'root ::= ' + pairs.map((p) => JSON.stringify(p.json)).join(' | ')
  const prompt = [
    '<|im_start|>system',
    'Тренер. Выбери важное упражнение по вопросу и изменениям. JSON [буква,тема,факт]. Темы: ' +
      options.join(', ') +
      '. Факт: усилие при отказе или запасе, иначе цель.<|im_end|>',
    '<|im_start|>user',
    ...descriptions.map((desc, i) => keys[i] + '. ' + desc),
    'Вопрос: ' + clean(query.text || focus[query.focus ?? 'summary'], 160) + '<|im_end|>',
    '<|im_start|>assistant',
    '<think>',
    '',
    '</think>',
    '',
    '',
  ].join('\n')
  const raw = await withModel('qwen', () => complete(prompt, grammar))
  const pair = pairs.find((p) => p.json === raw)
  if (!pair) throw new InvalidModelAnswer()
  return pair
}

export async function localReview(diary: Diary, query: Query, complete: Completion) {
  const history = diary.sessions.filter((s) => s.endedAt && s.sets.length).sort((a, b) => b.startedAt - a.startedAt)
  const equipment = stations(diary)
  const ids = matches(query.text ?? '', equipment)
  const latest = query.sessionId
    ? history.find((s) => s.id === query.sessionId)
    : (history.slice(0, 10).find((s) => !ids.size || s.sets.some((set) => ids.has(set.stationId))) ?? history[0])
  if (!latest || !diary.aiConsent) throw Error('No authorized data')
  const reply = (answer: string, more: string[] = [], provider: 'qwen' | 'nextpin' = 'qwen') => ({
    provider,
    answer,
    sourceSessionIds: [...new Set([latest.id, ...more])],
  })
  const pain = latest.sets.find((s) => s.effort === 'pain')
  if (pain || /дискомфорт|болит|болят|больно|(?:^|\s)бол(?:ь|и|ело|ела)(?:$|\s)/iu.test(words(query.text ?? ''))) {
    const station = pain && equipment.find((s) => s.id === pain.stationId)
    return reply(
      (station ? label(station) + '. Отмечен дискомфорт. ' : '') +
        'Прервите упражнение. Выберите замену без дискомфорта.',
      [],
      'nextpin',
    )
  }
  const scope =
    'Могу сравнить рабочие подходы, разобрать усилие и подсказать, на что обратить внимание в следующей тренировке.'
  if (
    query.text &&
    !ids.size &&
    !/трениров|подход|нагруз|вес|повтор|засто|плато|прогресс|дальше|измен|занят|мышц|упражнен|отказ|запас|усили|сравн|дневник|результат|совет|план|итог|жим|спин|ног|груд|рук|плеч|тяг|бицепс|трицепс/iu.test(
      query.text,
    )
  )
    return reply(scope, [], 'nextpin')
  const relevant = new Set(
    latest.sets.filter((s) => !s.warmup && (!ids.size || ids.has(s.stationId))).map((s) => s.stationId),
  )
  if (!relevant.size)
    return reply(
      ids.size
        ? 'Для этого упражнения нет рабочих подходов в выбранной истории.'
        : 'Записана только разминка. Для сравнения нужны рабочие подходы.',
      [],
      'nextpin',
    )
  const past = history
    .filter(
      (s) =>
        (s.gymId ?? 'home') === (latest.gymId ?? 'home') &&
        s.endedAt! <= latest.startedAt &&
        s.startedAt < latest.startedAt &&
        s.sets.some((x) => relevant.has(x.stationId)),
    )
    .slice(0, 9)
  // Find the same previous working sets as the diary before bounding the model's choices.
  const options = requestedTopics(query)
  const comparing = options.length === 1 && options[0] === 'динамика'
  const reviews = reviewExercises(comparing ? diary : { ...diary, sessions: past }, latest)
  const candidates = reviews
    .filter((r) => relevant.has(r.station.id) && (!comparing || r.previous))
    .sort((a, b) => Number(!!b.previous) - Number(!!a.previous))
    .slice(0, 6)
  if (!candidates.length) return reply(noComparison, [], 'nextpin')
  const facts = candidates.map((r) => outline(latest, r))
  const { i, topic, detail } = await select(
    complete,
    query,
    options,
    candidates.map((r, i) => [clean(label(r.station), 36), facts[i].brief].join(' ')),
  )
  const chosen = candidates[i]
  const { station, previous } = chosen
  const { effort, plan, progress, advice } = facts[i]
  const title = label(station) + '. '
  const context = detail === 'усилие' ? effort : plan
  if (topic === 'другое') return reply(scope)
  if (topic === 'застой') {
    const sessions = past.filter((s) => s.sets.some((x) => x.stationId === station.id))
    const status = exerciseStats([latest, ...sessions], station).plateau.status
    const finding =
      status === 'insufficient'
        ? 'Для оценки застоя пока мало сопоставимых данных.'
        : status === 'plateau'
          ? 'Расчётная сила почти не менялась. Возможен застой.'
          : 'По доступным тренировкам признаков застоя нет.'
    return reply(
      title + finding + ' ' + context + ' ' + advice,
      sessions.map((s) => s.id),
    )
  }
  if (topic === 'усилие' || topic === 'план')
    return reply(title + (topic === 'усилие' ? effort : context) + ' ' + advice)
  const sources = previous ? [previous.sessionId] : []
  if (topic === 'динамика') return reply(progressAnswer(chosen, context), sources)
  return reply(title + context + ' ' + progress + ' ' + advice, sources)
}
