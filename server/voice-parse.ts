import type { Effort, Station } from '../src/model.ts'
import { preferredBodyweightStation, preferredRepStation, stationKey } from '../src/domain/stationNames.ts'

const numbers = new Map<string, number>([
  ['нуль', 0],
  ['одна', 1],
  ['одно', 1],
  ['одну', 1],
  ['две', 2],
  ['тысяча', 1000],
  ['тысячу', 1000],
])
const small =
  'ноль один два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать семнадцать восемнадцать девятнадцать'
const tens = 'двадцать тридцать сорок пятьдесят шестьдесят семьдесят восемьдесят девяносто'
const hundreds = 'сто двести триста четыреста пятьсот шестьсот семьсот восемьсот девятьсот'
small.split(' ').forEach((word, i) => numbers.set(word, i))
tens.split(' ').forEach((word, i) => numbers.set(word, (i + 2) * 10))
hundreds.split(' ').forEach((word, i) => numbers.set(word, (i + 1) * 100))

// A cardinal has descending places. Never sum two adjacent counts or two sets.
function integer(text: string): number | null {
  if (/^\d{1,4}$/.test(text)) return Number(text)
  const words = text.replace(/^одн[ау] (тысяч[ау])(?= |$)/u, '$1').split(' ')
  let total = 0
  let limit = 10000
  for (const word of words) {
    const n = numbers.get(word)
    if (n === undefined || n >= limit || (n === 0 && words.length > 1)) return null
    total += n
    limit = n >= 1000 ? 1000 : n >= 100 ? 100 : n >= 20 ? 10 : 0
  }
  return total
}

function weight(text: string): number | null {
  if (/^\d{1,4}(?:\.\d{1,2})?$/.test(text)) return Number(text)
  if (text === 'полтора' || text === 'полторы') return 1.5
  const half = /^(.+?) (?:с|и) (половиной|четвертью)$/u.exec(text)
  if (half) {
    const whole = integer(half[1])
    return whole === null ? null : whole + (half[2] === 'половиной' ? 0.5 : 0.25)
  }
  const decimal = /^(.+?) (и|точка|запятая|цел(?:ая|ых)(?: и)?) (.+?)(?: (десятых|десятая|сотых|сотая))?$/u.exec(text)
  if (!decimal) return integer(text)
  const [, integerPart, marker, fractionPart, precision] = decimal
  const whole = integer(integerPart)
  let part = fractionPart
  // «Пятьдесят семь и пять» is common gym shorthand. Do not turn
  // two distinct weights («50 и 60») into a fractional weight.
  if (marker === 'и' && !precision && (numbers.get(part) ?? 10) >= 10) return null
  const pair = part.split(' ')
  const fraction = integer(part)
  if (whole === null) return null
  if (fraction !== null) part = /^\d+$/.test(part) ? part : String(fraction)
  else if (pair.length === 2 && pair.every((w) => /^\d$/.test(w) || (numbers.get(w) ?? 10) < 10))
    part = pair.map(integer).join('')
  else return null
  const places = precision?.startsWith('сот') ? 2 : precision ? 1 : 2
  if (part.length > places) return null
  return Number(whole + '.' + (precision ? part.padStart(places, '0') : part))
}

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/(\d),(?=\d)/gu, '$1.')
    .replace(/[,:;!?«»"…]|(?<!\d)\.|\.(?!\d)/gu, ' ')
    .replace(/(?<=\p{L})[-‐‑‒–—](?=\p{L})/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
const metric = /^(?:кг|кило|килограмм(?:а|ов)?|килограм)$/u
const pounds = /^(?:lbs?|фунт(?:а|ов)?)$/u
const times = /^(?:на|по|x|х|×|\*)$/u
const warmup = '(?:разминк[ау]|на разминке|разминочный(?: подход)?|разминочная)'
const leadingWarmup = new RegExp('^' + warmup + ' ', 'u')
const trailingWarmup = new RegExp('(?:^| )' + warmup + '$', 'u')
const repetitions = /^(?:раз|раза|повт|повтор|повтора|повторов|повторение|повторения|повторений)$/u

function rating(text: string) {
  if (!text) return ''
  if (/^(?:рабочий|рабочая|рабочее|рабочий подход)$/u.test(text)) return 'рабочий'
  if (/^почти (?:до отказа|в отказ)$/u.test(text)) return 'рабочий'
  if (/^(?:отказ|в отказ|до отказа|отказной)$/u.test(text)) return 'в отказ'
  if (/^(?:(?:почувствовала? )?(?:дискомфорт|боль)|с дискомфортом|с болью|(?:было )?больно)$/u.test(text))
    return 'дискомфорт'
  if (/^(?:запас|с запасом)$/u.test(text)) return 'запас'
  const spare = /^(?:запас |в запасе |с запасом (?:в )?)(.+?)(?:\+| плюс)?(?: повтор(?:а|ов|ения|ений))?$/u.exec(text)
  const n = spare && integer(spare[1])
  return n !== null && n >= 2 && n <= 9 ? 'запас ' + n : null
}

export type VoiceCommand =
  | { kind: 'next' | 'repeat' }
  | { kind: 'delta'; kg: number }
  | { kind: 'reps'; reps: number; effort: Effort; nearFailure: boolean }
  | { kind: 'edit'; reps?: number; kg?: number; effort?: Effort; nearFailure?: boolean }
  | { kind: 'rest'; seconds: number }
  | { kind: 'unclear'; hint: string }

function duration(text: string) {
  const span = /^(?:(?:(.+?) )?(?:мин|минут[ауы]?)(?: и | |$))?(?:(?:(.+?) )?(?:сек|секунд[ауы]?))?$/u.exec(text)
  if (!span || !text) return null
  const minutes = span[1] ? weight(span[1]) : text.includes('мин') ? 1 : 0
  const seconds = span[2] ? integer(span[2]) : text.includes('сек') ? 1 : 0
  if (minutes === null || seconds === null || (minutes && seconds >= 60)) return null
  const total = minutes * 60 + seconds
  return Number.isInteger(total) && total > 0 && total <= 600 ? total : null
}

function kilos(text: string) {
  const words = text.split(' ')
  if (!metric.test(words.pop() ?? '')) return null
  return weight(words.join(' '))
}

function spokenReps(text: string) {
  const words = text.split(' ')
  let i = 0
  while (numbers.has(words[i]) || /^\d+$/u.test(words[i])) i++
  const reps = integer(words.slice(0, i).join(' '))
  if (reps === null || reps < 1 || reps > 100) return null
  if (repetitions.test(words[i])) i++
  const tail = words
    .slice(i)
    .join(' ')
    .replace(/^усилие /u, '')
  const level = rating(tail)
  if (level === null) return null
  const effort: Effort = level.startsWith('запас')
    ? 'easy'
    : level === 'в отказ'
      ? 'failure'
      : level === 'дискомфорт'
        ? 'pain'
        : 'work'
  return { reps, effort: tail ? effort : undefined, nearFailure: tail.startsWith('почти ') }
}

// Parse only whole, explicit commands. Named exercises stay on the regular
// path and the fuzzy model never gets to invent a command, a number or a unit.
export function spokenCommand(raw: string): VoiceCommand | null {
  if (!raw || raw.length > 1000 || /[\/−–—?]/u.test(raw)) return null
  const text = normalize(raw)
    .replace(/^пожалуйста | пожалуйста$/gu, '')
    .replace(/(?<=\d)(?=кг|сек|мин)/gu, ' ')
  if (
    /^(?:следующее упражнение|дальше по плану|(?:покажи|открой) следующее упражнение|что дальше по плану)$/u.test(text)
  )
    return { kind: 'next' }
  if (
    /^(?:(?:и )?еще (?:один )?такой же(?: подход)?|еще один подход|повтори (?:последний )?подход|повтори последний|тот же подход)$/u.test(
      text,
    )
  )
    return { kind: 'repeat' }
  const timer = /^(?:(?:поставь|запусти|установи) )?(?:отдых|таймер(?: отдыха)?)(?: на)? (.+)$/u.exec(text)
  if (timer) {
    const seconds = duration(timer[1])
    return seconds
      ? { kind: 'rest', seconds }
      : { kind: 'unclear', hint: 'Уточни время отдыха до десяти минут. Например, «Поставь отдых на две минуты».' }
  }
  const change = /^(добавь|прибавь|увеличь|убавь|уменьши|снизь|сними|плюс|минус)(?: вес)?(?: на)? (.+)$/u.exec(text)
  if (change) {
    const amount = kilos(change[2])
    if (amount && amount <= 1500) {
      const more = /^(?:добавь|прибавь|увеличь|плюс)$/u.test(change[1])
      return { kind: 'delta', kg: more ? amount : -amount }
    }
    // «Добавь тягу верхнего блока 50 кг на 10» names a full set instead.
    if (change[1] !== 'добавь' || /^[\d]|^вес /u.test(change[2]) || numbers.has(change[2].split(' ')[0]))
      return {
        kind: 'unclear',
        hint: 'Назови изменение веса в килограммах. Например, «Убавь два с половиной килограмма».',
      }
  }
  const correction =
    /^(?:(?:исправь|измени|поправь) )?(?:последний подход|последний|в последнем подходе|вес последнего подхода)(?: был[оа]?| сделал[а]?)?(?: на)? (.+)$/u.exec(
      text.replace(/ (?:исправь|поправь)$/u, ''),
    )
  if (correction) {
    const value = correction[1].replace(/^вес (?:на )?/u, '')
    const kg = kilos(value)
    if (kg !== null && kg <= 1500) return { kind: 'edit', kg }
    const count = !text.includes('вес ') && spokenReps(value)
    if (count) return { kind: 'edit', ...count }
    return {
      kind: 'unclear',
      hint: 'Назови новое число повторов или вес в кг. Например, «Исправь последний подход на десять повторов».',
    }
  }
  const performed = /^(?:я )?(?:сделал[а]?|выполнил[а]?)(?: еще)? (.+)$/u.exec(text)
  if (performed) {
    const result = spokenReps(performed[1])
    if (result) return { kind: 'reps', ...result, effort: result.effort ?? 'work' }
  }
  return null
}

function details(rest: string, isWarmup: boolean) {
  const words = rest
    .replace(/(кг|lbs?)[xх](?=\s*\d)/gu, '$1 × ')
    .replace(/(?<=\d)(?=\p{L})|(?<=\p{L})(?=\d)/gu, ' ')
    .replace(/[×*]/gu, ' $& ')
    .split(/\s+/u)
  // Require either a unit or an explicit separator. In particular, "сто двадцать"
  // alone is not enough information to infer a set of 100 × 20.
  const split = words.findIndex((w) => times.test(w) || metric.test(w) || pounds.test(w))
  if (split < 1) return null
  const amount = weight(words.slice(0, split).join(' '))
  if (amount === null || amount > 1500) return null
  const unit = metric.test(words[split]) ? ' кг' : pounds.test(words[split]) ? ' lb' : ''
  let i = split + (unit ? 1 : 0)
  if (times.test(words[i])) i++
  const start = i
  while (numbers.has(words[i]) || /^\d+$/.test(words[i])) i++
  const reps = integer(words.slice(start, i).join(' '))
  if (reps === null || reps < 1 || reps > 100) return null
  if (repetitions.test(words[i])) i++
  let tail = words.slice(i).join(' ')
  if (leadingWarmup.test(tail) || trailingWarmup.test(tail)) {
    if (isWarmup) return null
    isWarmup = true
    tail = tail.replace(leadingWarmup.test(tail) ? leadingWarmup : trailingWarmup, '')
  }
  if (tail === 'усилие') return null
  tail = tail.replace(/^усилие /u, '')
  if (isWarmup && tail === 'рабочий подход') return null
  const effort = rating(tail)
  if (effort === null) return null
  return [`${amount}${unit}×${reps}`, isWarmup && 'разминка', effort].filter(Boolean).join(' ')
}

function nominative(name: string) {
  return name
    .replace(/^подтянул(?:ся|ась)(?= |$)/u, 'подтягивания')
    .replace(/^отжал(?:ся|ась)(?= |$)/u, 'отжимания')
    .replace(/^присела?(?= |$)/u, 'приседания')
    .replace(/^на турнике$/u, 'турник')
    .replace(/^на брусьях$/u, 'брусья')
    .replace(/^на (верхн|нижн)ем блоке$/u, '$1ий блок')
    .replace(/^на обратной бабочке$/u, 'обратная бабочка')
    .replace(/^на бабочке$/u, 'бабочка')
    .replace(/^на (гравитрон|кроссовер|пек дек)е$/u, '$1')
    .replace(/^(вертикальн|горизонтальн|рычажн|обратн|классическ|лицев|узк)ую /u, '$1ая ')
    .replace(/(^| )(румынск|станов)ую(?= |$)/u, '$1$2ая')
    .replace(/(^| )(тяг|бабочк|разводк|румынк|протяжк)у(?= |$)/u, '$1$2а')
    .replace(/^(становая|румынская)$/u, '$1 тяга')
    .replace(/^(гребл|ротаци|гиперэкстензи|скамь)ю(?= |$)/u, '$1я')
    .replace(/^(сгибани|разгибани)[ияю] (?=ног |рук |голени )/u, '$1е ')
    .replace(/^(?:ржим|режим|скажим) (?=(?:от груди|ногами|от плеч|лежа|штанги|гантелей|гантели)(?: |$))/u, 'жим ')
}

// Never let a name (including a personal alias) swallow a command, a second
// set, uncertainty, a negation or a safety marker.
const modifiers = new Set(
  'не нет ни без а но или либо и еще потом затем сначала вместо стоп плюс минус примерно около где кажется может вроде почти наверное наверно возможно я'.split(
    ' ',
  ),
)
function reserved(word: string) {
  return (
    modifiers.has(word) ||
    metric.test(word) ||
    pounds.test(word) ||
    repetitions.test(word) ||
    /^(?:отмен|удал|убери|сотр|очист|закончи|заверши|останови|замени|исправ|измен|откат|повтор|покаж|сброс|перепиш|верни)/u.test(
      word,
    ) ||
    /^(?:сдела|выполни|запиш|добав|пожалуйст|подход|вес|запас|усили|рабоч|отказ|размин|разомн)/u.test(word) ||
    /^(?:дискомф|боль|болит|боле|болят|забол|побалива|травм)/u.test(word)
  )
}

// Load qualifiers are recognized only immediately before the first number.
// A bare rep count or an explicit load type must never reach fuzzy matching.
const ownWeight = / (?:со своим весом|с (?:собственным|личным) весом|свой вес|без (?:веса|отягощения))$/u
const addedWeight = / (?:плюс|с отягощением|с дополнительным весом|с доп весом)$/u
const assistance = / (?:противовес|с противовесом)$/u
const ordinaryWeight = / (?:вес|(?:с )?весом)$/u
const perHand = / по$/u

// Preserve the ordinary command «сделал десять» and reject trailing
// instructions. Inverted word order is safe only for an explicit movement.
function repsFirst(input: string) {
  const match =
    /^(?:(?:я )?(?:сделал|выполнил)а? )?(.+?) (подтягивани[яйе](?: на турнике| обратным хватом)?|отжимани[яйе](?: на брусьях| от пола)?|приседани[яйе])$/u.exec(
      input,
    )
  if (!match || integer(match[1]) === null) return input
  return match[2].replace(/ни[йе](?= |$)/u, 'ния') + ' ' + match[1]
}

function extract(text: string) {
  if (!text || text.length > 1000 || /[\/?]/u.test(text)) return null
  const input = repsFirst(
    normalize(text)
      .replace(/ пожалуйста$/u, '')
      .replace(/ \+ *(?=\d|\p{L})/u, ' плюс ')
      .replace(/ногами под (?:сорок пять|45°?)(?: градусов)?(?= |$)/u, 'ногами под 45')
      .replace(/ногами под 45 на дисках/u, 'ногами под 45° на дисках'),
  )
  if (/[-‐‑‒−–—]/u.test(input)) return null
  const words = input.split(' ')
  // Split at the FIRST number only. Trying later boundaries could silently
  // absorb another weight or an entire set into a fuzzy exercise name.
  const index = words.findIndex((w, i) => {
    // «Жим ногами 45 на 10» uses 45 kg. In «жим ногами 45, 180 на 10»
    // the angle is part of a known name and the next number is the load.
    if (/^45°?$/u.test(w)) {
      if (words[i - 1] === 'под' && words[i - 2] === 'ногами') return false
      if (
        words[i - 1] === 'ногами' &&
        words[i - 2] === 'жим' &&
        (numbers.has(words[i + 1]) || /^\d/u.test(words[i + 1]))
      )
        return false
    }
    return numbers.has(w) || /^\d/u.test(w) || w === 'полтора' || w === 'полторы'
  })
  if (index <= 0) return null
  let original = words
    .slice(0, index)
    .join(' ')
    .replace(/^пожалуйста /u, '')
    .replace(/^(?:запиши(?:те)?|добавь(?:те)?|зафиксируй(?:те)?)(?: пожалуйста)? /u, '')
    .replace(/^(?:я )?(?:сделал|выполнил)а? /u, '')
    .replace(/^я (?=подтянул(?:ся|ась)|отжал(?:ся|ась)|присел)/u, '')
  const onReps = original.endsWith(' на')
  if (onReps) original = original.slice(0, -3)
  const qualifier = [ownWeight, addedWeight, assistance, ordinaryWeight, perHand].find((re) => re.test(original))
  const mentioned = qualifier && original.match(qualifier)![0]
  if (qualifier) original = original.replace(qualifier, '')
  const beforeWeight = / (?:я )?(?:сделал|выполнил)а?$/u
  const verbLast = beforeWeight.test(original)
  if (verbLast) original = original.replace(beforeWeight, '').replace(/^я (?=на )/u, '')
  const warm = leadingWarmup.test(original) || trailingWarmup.test(original)
  if (warm) original = original.replace(leadingWarmup.test(original) ? leadingWarmup : trailingWarmup, '')
  if (!verbLast) original = original.replace(beforeWeight, '')
  original = original.replace(/^подход /u, '')
  if (!original || original.split(' ').some(reserved)) return null
  const rest = words.slice(index).join(' ')
  const explicit = details(rest, warm)
  if ((onReps && explicit) || (!explicit && qualifier && qualifier !== ownWeight)) return null
  const suffix = explicit ?? details('0 на ' + rest, warm)
  if (!suffix) return null
  const zero = /^0(?: кг)?×/u.test(suffix)
  if ((qualifier === ownWeight && !zero) || (qualifier === addedWeight && zero)) return null
  // TinyASR can hear «жим гантелей лёжа по …» as «режим гантели лёжа по …».
  // Only «по» gives us enough information to assume two dumbbells here.
  const movement = nominative(original)
  const name = qualifier === perHand ? movement.replace(/^жим гантели(?= |$)/u, 'жим гантелей') : movement
  // The counterweight shorthand applies to the two bare nouns only.
  // «Подтянулся с весом» and «отжался на брусьях» name free exercises.
  const assisted =
    qualifier === assistance || (name === original && qualifier !== addedWeight && mentioned !== ' с весом')
  const target = zero ? preferredRepStation(name) : preferredBodyweightStation(name, assisted)
  return { original, name, suffix, target, qualifier, mentioned, implicit: !explicit }
}

// Only the name can be resolved approximately. Numeric labels (e.g. №2)
// remain available for exact matching, but never for model-assisted lookup.
export function spokenParts(text: string): { name: string; suffix: string } | null {
  const parts = extract(text)
  if (!parts || parts.target || parts.implicit || (parts.qualifier && parts.qualifier !== ordinaryWeight)) return null
  const { name, suffix } = parts
  if (name.length < 3 || name.length > 80 || !/^[а-яa-z]+(?: [а-яa-z]+){0,7}$/u.test(name)) return null
  if (/^(?:тяга|жим|станок|тренажер|блок|упражнение)$/u.test(name)) return null
  // An ASR fragment such as «двадцат пять» must not become the name
  // «... двадцат» followed by a seemingly valid five-kilo set.
  const words = name.split(' ')
  const numeric =
    /^(?:нол|нул|один|одн[ауо]|двад|двух|трид|четыр|сорок|пят|шест|семь|восем|девя|десят|сот|тысяч|полтор|половин|полтин|точка|запят|целы)/u
  if (words.some((word) => numeric.test(word))) return null
  const movement = /^(?:жим|тяга|бабочка|присед|сгибание|разгибание|подтягивания|отжимания)$/u
  if (words.filter((word) => movement.test(word)).length > 1) return null
  return { name, suffix }
}

// The caller still checks the result via parseSet with the current body
// weight and stop flags. A collision with a personal name stays ambiguous.
export function spokenSet(text: string, stations: Station[]): string | null {
  const parts = extract(text)
  if (!parts) return null
  const { original, name, target, qualifier, mentioned, implicit } = parts
  const keys = new Set([stationKey(original), stationKey(name)])
  if (mentioned) keys.add(stationKey(name + mentioned))
  // «Выпады без веса» and «икры с собственным весом» need the full
  // bodyweight label; their shorter aliases can refer to other equipment.
  if (qualifier === ownWeight) keys.add(stationKey(name + ' со своим весом'))
  let match: Station | undefined
  for (const station of stations) {
    if (
      station.id !== target &&
      ![station.name, ...station.aliases].some((label) => keys.has(stationKey(normalize(label))))
    )
      continue
    if (target && station.id !== target) {
      // The short label also belongs to the unassisted exercise. Do not
      // silently fall back to it when the assisted station is hidden.
      if (station.id === preferredBodyweightStation(name, false) || (target === 'air-squat' && station.id === 'squat'))
        continue
      return null
    }
    const type = station.equipmentType
    if ((implicit || qualifier === ownWeight || qualifier === addedWeight) && type !== 'bodyweight_plus') continue
    if (qualifier === assistance && type !== 'bodyweight_assisted') continue
    if (qualifier === perHand && (type !== 'dumbbell' || station.paired === false)) continue
    if (match && match.id !== station.id) return null
    match = station
  }
  return match ? match.name + ' ' + parts.suffix : null
}
