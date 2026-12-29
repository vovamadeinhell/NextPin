import type { Station } from '../src/model.ts'
import { muscleNames } from '../src/domain/catalog.ts'
import { stationKey } from '../src/domain/stationNames.ts'

export const words = (s: string) =>
  ' ' +
  s
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/[^а-яa-z0-9]+/g, ' ')
    .trim() +
  ' '
export const clean = (s: string, n: number) =>
  s
    .replace(/[<>|\p{C}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, n)
    .trim()
export const label = (s: Station) =>
  s.templateId || /https?:|@|\p{C}/iu.test(s.name)
    ? 'Упражнение на группу «' + muscleNames[s.primary] + '»'
    : clean(s.name, 64)

// Prefer a complete station name, then a distinctive stem ("тягой", "тяга").
// An explicit reference to an absent station must never select a different one.
export function matches(text: string, equipment: Station[]) {
  const input = words(stationKey(text))
    .replace(/ (жим|присед)(?:а|е|у|ом)(?= )/gu, ' $1')
    .replace(/ (приседани|подтягивани|отжимани)(?:ях|й|я|и)(?= )/gu, ' $1я')
    .replace(/ тяг(?:е|у|и|ой)(?= )/gu, ' тяга')
    .replace(/ брусьях /gu, ' брусья ')
  // Terms in a question about the set itself (e.g. «с каким весом»)
  // are not evidence for an exercise whose alias includes «с весом».
  const tokens = input
    .trim()
    .split(' ')
    .filter(
      (t) =>
        t.length >= 4 &&
        !/^(подход|тренир|повтор|рабоч|сво|послед|вес|собствен|отягощен|делал|сделал|перв|втор|трет|како|каки)/u.test(
          t,
        ),
    )
  const scored = equipment.map((s) => {
    const names = [s.name, ...s.aliases].map((name) => words(stationKey(name)))
    const exact = Math.max(0, ...names.map((name) => (name.length > 3 && input.includes(name) ? name.length : 0)))
    const stems = tokens.filter((t) => names.some((name) => name.includes(' ' + t.slice(0, t.length >= 6 ? 4 : 3))))
    return { id: s.id, score: exact ? 1000 + exact : stems.length }
  })
  const best = Math.max(0, ...scored.map((s) => s.score))
  return new Set(scored.filter((s) => best && s.score === best).map((s) => s.id))
}
