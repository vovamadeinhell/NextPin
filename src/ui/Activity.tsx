import { useMemo, useState } from 'react'
import { ChevronDown, Medal, Target } from 'lucide-react'
import type { Diary } from '@/model'
import { activity, monthId } from '@/domain/activity'
import { Picker } from './Dropdown'
import { change, fmt } from './common'
import './activity.css'

const goals = [
  { value: '0', label: 'Без цели' },
  ...Array.from({ length: 100 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) })),
]
const day = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit' })
const monthName = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric' })
type ActivityProps = { diary: Diary; month: number; count: number }

function Comparison({ diary, month }: Pick<ActivityProps, 'diary' | 'month'>) {
  const [span, setSpan] = useState<'week' | 'month'>('month')
  const data = useMemo(() => activity(diary, month, Date.now(), span), [diary, month, span])
  const { current, previous, streak, longest, earned, next, total } = data
  return (
    <>
      <div className="np-streaks">
        <div>
          <strong>{streak}</strong>Недель подряд
        </div>
        <div>
          <strong>{longest}</strong>Лучшая серия
        </div>
      </div>
      <p className="muted">
        Для серии достаточно одной тренировки в неделю. Пропуск прерывает серию только в конце недели.
      </p>
      <div className="np-milestone">
        <Medal size={22} aria-hidden />
        <div>
          <strong>
            {earned
              ? earned === 1
                ? 'Первая тренировка'
                : 'Пройден рубеж · ' + fmt(earned)
              : 'Впереди первая тренировка'}
          </strong>
          <small>
            Всего тренировок · {fmt(total)}
            {next && '. Следующий рубеж · ' + fmt(next)}
          </small>
        </div>
      </div>
      <div className="row between wrap">
        <h3>Сравнение</h3>
        <div className="np-span" role="group" aria-label="Период сравнения">
          <button type="button" aria-pressed={span === 'week'} onClick={() => setSpan('week')}>
            Неделя
          </button>
          <button type="button" aria-pressed={span === 'month'} onClick={() => setSpan('month')}>
            Месяц
          </button>
        </div>
      </div>
      <table aria-label="Сравнение периодов">
        <thead>
          <tr>
            <th scope="col">Период</th>
            {[previous, current].map((period) => (
              <th scope="col" key={period.from}>
                {day.format(period.from)}–<wbr />
                {day.format(period.until - 1)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(
            [
              ['Тренировки', 'sessions'],
              ['Рабочие подходы', 'sets'],
              ['Тоннаж, кг', 'tonnage'],
            ] as const
          ).map(([label, key]) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              <td>{fmt(previous[key])}</td>
              <td>{fmt(current[key])}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted">По дате начала завершённых тренировок. Разминка не входит в подходы и тоннаж.</p>
    </>
  )
}

export function Activity({ diary, month, count }: ActivityProps) {
  const [open, toggle] = useState(false)
  const key = monthId(month)
  const goal = diary.monthGoals?.[key] ?? 0
  return (
    <section className="np-activity" aria-label="Активность">
      <button className="np-activity-toggle" type="button" aria-expanded={open} onClick={() => toggle(!open)}>
        <Target size={19} aria-hidden />
        <span>
          {goal
            ? (count >= goal ? 'Цель выполнена' : 'Цель месяца') + ' · ' + count + ' из ' + goal
            : 'Цель на месяц и серии'}
          {goal > 0 && (
            <span className="np-goal-track">
              <span style={{ width: Math.min(100, (100 * count) / goal) + '%' }} />
            </span>
          )}
        </span>
        <ChevronDown size={17} aria-hidden />
      </button>
      {open && (
        <div className="np-activity-body">
          <div className="np-goal">
            <span>
              Цель на месяц<small>Тренировок за {monthName.format(month)}</small>
            </span>
            <Picker
              label="Цель на месяц"
              align="end"
              value={String(goal)}
              options={goals}
              onChange={(value) => {
                if (Number(value) !== goal) change({ type: 'monthGoal', month: key, value: Number(value) })
              }}
            />
          </div>
          <Comparison diary={diary} month={month} />
        </div>
      )}
    </section>
  )
}
