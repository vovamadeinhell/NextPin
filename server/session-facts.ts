import { load } from '../src/domain/equipment.ts'
import { workingTotals } from '../src/domain/review.ts'
import type { Diary, Session, Station, WorkoutSet } from '../src/model.ts'
import { stations } from '../src/state.ts'
import { label, matches, words } from './review-text.ts'
import { setCount } from './chatFormat.ts'

const kg = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' кг'
const plural = new Intl.PluralRules('ru')

function workingCount(n: number) {
  const form = plural.select(n)
  return n + (form === 'one' ? ' рабочий подход' : form === 'few' ? ' рабочих подхода' : ' рабочих подходов')
}

export function setLabel(station: Station, set: WorkoutSet | { kg: number; reps: number; loadKg?: number }) {
  const weight = kg(set.kg)
  const shown =
    station.equipmentType === 'dumbbell' && station.paired !== false
      ? weight + ' на гантель'
      : station.equipmentType === 'bodyweight_assisted'
        ? 'противовес ' + weight
        : station.equipmentType === 'bodyweight_plus'
          ? 'отягощение +' + weight
          : weight
  const actual = 'bodyKg' in set ? load(station, set.kg, set.bodyKg) : set.loadKg
  return shown + ' × ' + set.reps + (actual !== undefined && actual !== set.kg ? ' (нагрузка ' + kg(actual) + ')' : '')
}

// An ordinal selects a row in the requested group. Weights, reps and totals
// always come from the recorded sets, never from numbers in the question.
function setNumber(q: string, count: number) {
  const before =
    / (\d+)(?: ?(?:м|ом|ем|й|ый|ой|ий|го|ого))? (?:(?:рабоч|разминочн)[а-я]+ )?(?:подход|сет)(?:е|а|у|ом)? /u
  const after = / (?:подход|сет)(?:е|а|у|ом)? (?:номер )?(\d+) (?!(?:кг|килограмм|раз|повтор))/u
  const number = before.exec(q) ?? after.exec(q)
  if (number) return Number(number[1])
  if (/ последн/.test(q)) return count
  const ordinals = [
    'перв',
    'втор',
    'треть',
    'четверт',
    'пят',
    'шест',
    'седьм',
    'восьм',
    'девят',
    'десят',
    'одиннадцат',
    'двенадцат',
    'тринадцат',
    'четырнадцат',
    'пятнадцат',
    'шестнадцат',
    'семнадцат',
    'восемнадцат',
    'девятнадцат',
    'двадцат',
  ]
  const word = / ([а-я]+) (?:(?:рабоч|разминочн)[а-я]+ )?(?:подход|сет)(?:е|а|у|ом)? /u.exec(q)?.[1]
  if (!word) return
  const index = ordinals.indexOf(word === 'третий' ? 'треть' : word.replace(/(?:ый|ой|ий|ем|ом|его|ого|ему|ому)$/u, ''))
  if (index !== -1) return index + 1
}

// "Последняя тренировка" scopes the entry, not the row within it.
const lastWorkout = / последн(?:яя|юю|ей|его|ее|ем) (?:завершенн[а-я]+ )?(тренировк[а-я]+|заняти[а-я]+) /u
const lastSet = / последн(?:ий|его|ем|ему) (?:(?:рабоч|разминочн)[а-я]+ )?(?:подход|сет)(?:е|а|у|ом)? /u

function latestEntry(sessions: Session[], bySet: boolean, ids: Set<string>, warmOnly: boolean) {
  let latest: Session | undefined
  let timestamp = -Infinity
  for (const session of sessions) {
    if (!session.endedAt || !session.sets.length) continue
    const at = bySet
      ? session.sets.findLast((s) => !!s.warmup === warmOnly && (!ids.size || ids.has(s.stationId)))?.at
      : session.endedAt
    if (at !== undefined && at > timestamp) {
      timestamp = at
      latest = session
    }
  }
  return latest
}

// A general /ai question needs an explicit time scope. Comparisons, coaching
// and questions about a period must not silently become a single workout.
export function diaryFacts(diary: Diary, text: string, target?: Session) {
  const input = words(text)
  const byWorkout = lastWorkout.test(input)
  if (!target && !byWorkout && !lastSet.test(input)) return
  const q = input.replace(lastWorkout, ' $1 ')
  const advice =
    /почему|стоит ли|надо|нужно|совет|рекоменд|оптимальн|лучше|безопас|долж|можно|нормальн|достаточ|слишком|план|целев/
  const change = /увелич|добав|уменьш|сниз|повыс|брать|взять|поставить|делать|сделать|выбрать|следующ|завтра/
  const trend = /прошл|предыдущ|недел|месяц|измен|динамик|плато|засто|сравн|прогресс/
  const effort = /усили|дискомфорт|отказ|запас|бол[иьяе]|техник/
  if ([advice, change, trend, effort].some((pattern) => pattern.test(q))) return
  const volume = /объем|тоннаж|сколько (?:я )?(?:всего )?(?:кг|килограмм|поднял|суммарно)/.test(q)
  const counts = /подход| сет(?:а|ов|ы)? |размин|упражнен/.test(q)
  const details =
    /вес|повтор|нагрузк|отягощен|противовес|сколько раз|по подходам|(?:покажи|перечисли|какие) подход/.test(q)
  if (!volume && !counts && !details) return
  if (!volume && !/сколько|количеств|число|как(?:о|и|ая)|покажи|перечисли|назови|напомни|итого|всего/.test(q)) return

  const all = stations(diary)
  const ids = matches(q.replace(/ (?:с?делал[аи]?|выполнил[аи]?) /g, ' '), all)
  const warmOnly = /размин/.test(q) && !/рабоч|без размин/.test(q)
  const session = target ?? latestEntry(diary.sessions, !byWorkout, ids, warmOnly)
  if (!session)
    return {
      session,
      answer: byWorkout
        ? 'В дневнике пока нет завершённых тренировок с подходами.'
        : 'В завершённых тренировках нет такого ' + (warmOnly ? 'разминочного' : 'рабочего') + ' подхода.',
    }
  const reply = (answer: string) => ({ session, answer })
  const equipment = new Map(all.map((s) => [s.id, s]))
  const sets = ids.size ? session.sets.filter((s) => ids.has(s.stationId)) : session.sets
  if (!sets.length) return reply('В этой тренировке нет подходов по указанному упражнению.')
  const scoped = new Set(sets.map((s) => s.stationId))
  if (ids.size && scoped.size > 1)
    return reply('Под это название подходят несколько упражнений. Уточните название из дневника.')
  const work = sets.filter((s) => !s.warmup)
  const warm = sets.filter((s) => s.warmup)
  const totals = workingTotals(sets, equipment)
  const lines = [workingCount(totals.sets) + '. Общий объём — ' + kg(totals.tonnage) + '.']
  if (warm.length) lines.push('Разминка — ' + setCount(warm.length) + '. Она не входит в объём.')
  if (/упражнен/.test(q))
    lines.push('Упражнений с рабочими подходами — ' + new Set(work.map((s) => s.stationId)).size + '.')
  if (!warmOnly && /повтор|сколько раз/.test(q) && work.length > 1)
    lines.push('Всего рабочих повторов — ' + totals.reps + '.')
  const selected = warmOnly ? warm : work
  if (warmOnly && !warm.length) lines.push('Разминка не записана.')
  const breakdown = []
  const number = setNumber(q, selected.length)
  if (details || number !== undefined || selected.length === 1) {
    const rows = number === undefined ? selected : number > 0 ? selected.slice(number - 1, number) : []
    if (number !== undefined && !rows.length) lines.push('Подхода с таким номером нет.')
    for (const set of rows.slice(0, 10)) {
      const station = equipment.get(set.stationId)!
      const prefix = (warmOnly ? 'Разминка · ' : '') + (number !== undefined ? 'Подход ' + number + ' · ' : '')
      breakdown.push(prefix + (ids.size ? '' : label(station) + ' — ') + setLabel(station, set))
    }
    if (rows.length > 10) lines.push('Показаны первые 10 подходов. Остальные есть в карточке тренировки.')
  }
  if (details && !volume && breakdown.length === 1) lines.unshift(...breakdown)
  else lines.push(...breakdown)
  if (ids.size) lines.unshift(label(equipment.get(sets[0].stationId)!))
  if (session.sets.some((s) => s.effort === 'pain')) lines.push('Отмечен дискомфорт. Выберите замену без дискомфорта.')
  return reply(lines.join('\n'))
}
