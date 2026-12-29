import type { Station, Setup } from '../src/model.ts'

const plurals = new Intl.PluralRules('ru')
export function setCount(n: number) {
  const form = plurals.select(n)
  return `${n} ${form === 'one' ? 'подход' : form === 'few' ? 'подхода' : 'подходов'}`
}

export function weightLabel(s: Station, kg: number) {
  switch (s.equipmentType) {
    case 'bodyweight_assisted':
      return `Противовес ${kg} кг`
    case 'bodyweight_plus':
      return kg === 0 ? 'Свой вес · +0 кг' : `+${kg} кг`
    case 'dumbbell':
      return `${kg} кг на гантель`
    default:
      return `${kg} кг`
  }
}

export const setupLabels: Record<keyof Setup, string> = {
  seat: 'Сиденье',
  back: 'Спинка',
  pad: 'Валик',
  angle: 'Угол',
  pulley: 'Ролик',
  handle: 'Рукоять',
}
