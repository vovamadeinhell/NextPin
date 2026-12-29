import { useMemo, type Dispatch, type SetStateAction } from 'react'
import { Trophy } from 'lucide-react'
import { muscleNames } from '@/domain'
import { exerciseStats, visitCalendar, weeklyMuscleLoad } from '@/domain/statistics'
import type { Muscle, Session, Station } from '@/model'
import { Picker } from './Dropdown'
import { date, fmt } from './common'
import './statistics.css'

const longDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long' })
const shortDate = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit' })
const resultDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' })

export function Calendar({
  sessions,
  month,
  selected,
  select,
}: {
  sessions: Session[]
  month: number
  selected: number | null
  select: (day: number | null) => void
}) {
  const { days, offset } = visitCalendar(sessions, month)
  const count = days.filter(({ visits }) => visits > 0).length
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return (
    <section className="np-calendar" aria-label="Календарь посещений">
      <div className="np-days">
        {['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map((label) => (
          <small key={label}>{label}</small>
        ))}
        {days.map(({ at, visits }, index) => {
          const style = index === 0 ? { gridColumnStart: offset + 1 } : undefined
          const current = at === today ? 'date' : undefined
          return visits ? (
            <button
              key={at}
              style={style}
              aria-current={current}
              aria-label={longDate.format(at) + ', тренировок ' + visits}
              aria-pressed={at === selected}
              onClick={() => select(at === selected ? null : at)}
            >
              {index + 1}
            </button>
          ) : (
            <span key={at} style={style} aria-current={current}>
              {index + 1}
            </span>
          )
        })}
      </div>
      <div className="row between np-day-filter">
        <span aria-live="polite">{selected === null ? 'Дней с тренировками · ' + count : date(selected)}</span>
        {selected !== null && (
          <button className="text-btn" onClick={() => select(null)}>
            Весь месяц
          </button>
        )}
      </div>
    </section>
  )
}

type Stats = ReturnType<typeof exerciseStats>

function Plateau({ plateau }: { plateau: Stats['plateau'] }) {
  const { status, first, last } = plateau
  const period = first && last ? resultDate.formatRange(first.at, last.at) : ''
  return (
    <div className="np-plateau">
      {status === 'insufficient' ? (
        <>
          <h3>Проверка на застой</h3>
          <p className="muted">
            Нужны 4 тренировочных дня за период от 2 до 6 недель.{' '}
            {plateau.count < 4
              ? `Сейчас ${plateau.count} из 4`
              : plateau.span < 14
                ? 'Между первым и последним днём пока меньше двух недель'
                : 'Перерыв между первым и последним днём больше шести недель'}
            {period && ' · ' + period}. После дискомфорта отсчёт начинается со следующего дня.
          </p>
        </>
      ) : (
        <>
          <h3>{status === 'plateau' ? 'Возможный застой' : 'Признаков застоя нет'}</h3>
          <p className="muted">
            {period} · 4 тренировочных дня.{' '}
            {status === 'plateau'
              ? 'Разброс дневных максимумов e1RM в пределах 2%. К концу периода роста нет.'
              : last.value > first.value + 1e-8
                ? 'Лучший e1RM за день вырос с ' + fmt(first.value) + ' до ' + fmt(last.value) + ' кг.'
                : 'Разброс дневных максимумов e1RM больше 2%.'}
            {last.value <= first.value + 1e-8 &&
              (plateau.max === plateau.min
                ? ' Каждый раз по ' + fmt(plateau.min) + ' кг.'
                : ' От ' + fmt(plateau.min) + ' до ' + fmt(plateau.max) + ' кг.')}
          </p>
        </>
      )}
    </div>
  )
}

export function StrengthDetails({ stats, metric }: { stats: Stats; metric: 'weight' | 'rm' }) {
  const { latest, previous, records } = stats
  if (!latest || !records) return null
  const delta = stats.delta?.[metric] ?? 0
  return (
    <>
      <div className="np-comparison">
        <h3>С прошлой тренировки</h3>
        {previous ? (
          <>
            <strong data-direction={Math.sign(delta)}>
              {delta === 0 ? 'Без изменений' : (delta > 0 ? '+' : '−') + fmt(Math.abs(delta)) + ' кг'}
            </strong>
            <p className="muted">
              {date(previous[metric].at)} · {fmt(previous[metric].value)} кг → {date(latest[metric].at)} ·{' '}
              {fmt(latest[metric].value)} кг
            </p>
          </>
        ) : (
          <p className="muted">Сравнение появится после следующей тренировки с этим упражнением.</p>
        )}
      </div>
      <div className="np-records">
        <h3 className="row">
          <Trophy size={17} aria-hidden />
          Личные рекорды
        </h3>
        {(['weight', 'rm'] as const).map((key) => {
          const best = records[key]
          return (
            <div className="np-best" key={key}>
              <span>
                {key === 'weight' ? 'Нагрузка' : 'e1RM'}
                <small>{resultDate.format(best.at)}</small>
              </span>
              <span>
                <strong>{fmt(best.value)} кг</strong>
                <small>
                  {fmt(best.loadKg)} кг × {best.reps}
                </small>
              </span>
            </div>
          )
        })}
      </div>
      <Plateau plateau={stats.plateau} />
    </>
  )
}

const options = (Object.keys(muscleNames) as Muscle[]).map((value) => ({ value, label: muscleNames[value] }))

export function WeeklyLoad({
  history,
  equipment,
  primary,
  muscle: [chosen, choose],
}: {
  history: Session[]
  equipment: Map<string, Station>
  primary?: Muscle
  muscle: [Muscle | null, Dispatch<SetStateAction<Muscle | null>>]
}) {
  const weeks = useMemo(() => weeklyMuscleLoad(history, equipment, Date.now()), [history, equipment])
  const muscle =
    chosen ??
    primary ??
    weeks
      .findLast((week) => week.sets.size)
      ?.sets.keys()
      .next().value ??
    'chest'
  const values = weeks.map(({ sets }) => sets.get(muscle) ?? 0)
  const max = Math.max(...values)
  return (
    <section className="panel stack np-weekly">
      <h2>Нагрузка по мышцам</h2>
      <Picker label="Группа мышц" options={options} value={muscle} onChange={(value) => choose(value as Muscle)} />
      {max > 0 ? (
        <figure>
          <figcaption>Рабочие подходы за 6 недель</figcaption>
          <div className="np-bars" aria-label={muscleNames[muscle]} role="list">
            {weeks.map(({ at }, index) => (
              <div key={at} role="listitem">
                <strong>{fmt(values[index])}</strong>
                <div className="np-bar">
                  <span style={{ height: (values[index] / max) * 100 + '%' }} />
                </div>
                <small>{shortDate.format(at)}</small>
              </div>
            ))}
          </div>
          <small>Даты начала недель. Последняя неделя ещё идёт.</small>
        </figure>
      ) : (
        <p className="muted">За последние 6 недель на эту группу нет рабочих подходов.</p>
      )}
      <p className="muted">
        За подход основная группа получает 1, каждая дополнительная — 0,5. Разминки и незавершённые тренировки не
        учитываются.
      </p>
    </section>
  )
}
