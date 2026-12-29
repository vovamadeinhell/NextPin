import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type Dispatch,
  type SetStateAction,
} from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Plus, Share2, Trash2 } from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { GlassButton, GlassTabs } from '@/components/liquid-glass'
import { Picker } from './Dropdown'
import { toast } from '@/components/liquid-glass/glass-toast'
import { shareSummary, workoutSummary } from '@/anatomy/summary'
import { effortNames, load } from '@/domain'
import { countsForStrength, exerciseStats, monthStart } from '@/domain/statistics'
import type { Diary, Measurement, Muscle, Session, Station } from '@/model'
import { allGyms, stations } from '@/state'
import { change, Confirm, date, fmt, report } from './common'
import { SessionReview } from './SessionReview'
import { EditSet } from './EditSet'
import { Calendar, StrengthDetails, WeeklyLoad } from './Statistics'
import { Activity } from './Activity'
import { useNav } from './navigation'
import './diary.css'

const month = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric' })
const shortDate = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit' })
const fullDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' })
const shortTime = new Intl.DateTimeFormat('ru-RU', { timeStyle: 'short' })

type Point = { at: number; value: number }
type Entries = { diary: Diary; history: Session[]; equipment: Map<string, Station> }
type Selection<T> = [T, Dispatch<SetStateAction<T>>]
type Metric = 'weight' | 'rm'

function Trend({
  data,
  unit = 'кг',
  color = '#ad94ff',
  label,
}: {
  data: Point[]
  unit?: string
  color?: string
  label: string
}) {
  const id = useId()
  const last = data.at(-1)
  const ticks = { fill: '#b3b5c8', fontSize: 11 }
  if (!last) return <p className="muted">Пока нет данных. Укажите этот показатель при добавлении замера.</p>
  const difference = last.value - data[0].value
  return (
    <div className="np-trend">
      <div className="row between wrap">
        <div>
          <strong>{fmt(last.value)}</strong> {unit}
        </div>
        <span className="muted">
          {data.length > 1
            ? `${difference > 0 ? '+' : ''}${fmt(difference)} ${unit === '%' ? 'п. п.' : unit} с ${date(data[0].at)}`
            : date(last.at)}
        </span>
      </div>
      <ResponsiveContainer height={155} minWidth={0} initialDimension={{ width: 240, height: 155 }}>
        <AreaChart data={data} margin={{ left: 0, right: 22, top: 12, bottom: 0 }} aria-label={label}>
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity=".33" />
              <stop offset="1" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="#ffffff15" />
          <XAxis
            dataKey="at"
            interval="preserveStartEnd"
            tick={ticks}
            tickMargin={8}
            tickFormatter={(at) => shortDate.format(at)}
            minTickGap={12}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            width={last.value >= 1000 ? 58 : 42}
            tick={ticks}
            tickFormatter={(value) => fmt(value)}
            tickCount={4}
            axisLine={false}
            tickLine={false}
            domain={[(min: number) => Math.max(0, Math.floor(min - 0.5)), (max: number) => Math.ceil(max + 0.5)]}
          />
          <Tooltip
            labelFormatter={(at) => fullDate.format(Number(at))}
            formatter={(value) => [fmt(Number(value)) + ' ' + unit, label]}
            contentStyle={{ backgroundColor: '#20202e', border: '1px solid #ffffff1a', borderRadius: 14, fontSize: 12 }}
            isAnimationActive={false}
            cursor={{ strokeDasharray: '3 5', stroke: '#a9a9be' }}
          />
          <Area
            dataKey="value"
            type="monotone"
            stroke={color}
            fill={`url(#${id})`}
            strokeWidth={2.5}
            dot={data.length < 20 ? { r: 3, fill: '#15161d', strokeWidth: 2 } : false}
            activeDot={{ r: 5 }}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

function Strength({
  diary,
  history,
  equipment,
  gym: [selectedGym, chooseGym],
  exercise: [chosen, choose],
  measure: [metric, setMetric],
  muscle,
}: Entries & {
  gym: Selection<string | null>
  exercise: Selection<string | null>
  measure: Selection<Metric>
  muscle: Selection<Muscle | null>
}) {
  const gyms = allGyms(diary)
  const gymId = gyms.find((item) => item.id === selectedGym)?.id ?? gyms[0].id
  const visits = useMemo(() => history.filter((entry) => (entry.gymId ?? 'home') === gymId), [history, gymId])
  const gymPicker = gyms.length > 1 && (
    <Picker
      label="Зал для графика силы"
      options={gyms.map(({ id, name }) => ({ value: id, label: name }))}
      value={gymId}
      onChange={chooseGym}
    />
  )
  const options = useMemo(() => {
    const ids = new Set(visits.flatMap((session) => session.sets.filter(countsForStrength).map((set) => set.stationId)))
    return [...equipment.values()]
      .filter((station) => ids.has(station.id))
      .map((station) => ({ value: station.id, label: station.name, keywords: station.aliases }))
  }, [equipment, visits])
  const station = equipment.get(options.find((item) => item.value === chosen)?.value ?? options[0]?.value)
  const stats = useMemo(() => station && exerciseStats(visits, station), [visits, station])
  const weekly = <WeeklyLoad history={history} equipment={equipment} primary={station?.primary} muscle={muscle} />
  if (!station || !stats)
    return (
      <>
        <section className="panel stack">
          <h2>Динамика силы</h2>
          {gymPicker}
          <p className="muted">Для графика нужен рабочий подход без дискомфорта в завершённой тренировке.</p>
        </section>
        {weekly}
      </>
    )
  const trend = stats.points.map((point) => ({ at: point[metric].at, value: point[metric].value }))
  return (
    <>
      <section className="panel stack np-strength">
        <div className="row between wrap">
          <h2>Динамика силы</h2>
          <GlassTabs
            aria-label="Показатель силы"
            value={metric}
            onValueChange={setMetric}
            options={[
              { value: 'weight', label: 'Нагрузка' },
              { value: 'rm', label: 'e1RM' },
            ]}
          />
        </div>
        {gymPicker}
        <Picker label="Упражнение" search="Найти упражнение" options={options} value={station.id} onChange={choose} />
        <Trend data={trend} label={metric === 'rm' ? 'e1RM' : 'Нагрузка'} />
        <p className="muted">
          {metric === 'rm'
            ? 'Лучший расчётный максимум на одно повторение за каждую тренировку.'
            : 'Максимальная нагрузка за каждую тренировку.'}
          {station.equipmentType === 'bodyweight_assisted' && ' Вес тела за вычетом противовеса.'}
          {station.equipmentType === 'bodyweight_plus' && ' Вес тела вместе с отягощением.'}
          {station.equipmentType === 'dumbbell' && station.paired !== false && ' Учитывается вес пары гантелей.'}{' '}
          Разминки и подходы с дискомфортом исключены.
        </p>
        <StrengthDetails stats={stats} metric={metric} />
      </section>
      {weekly}
    </>
  )
}

const measurementFields = [
  { value: 'bodyKg', label: 'Вес', title: 'Вес тела, кг', min: 20, max: 450 },
  { value: 'muscleKg', label: 'Мышцы', title: 'Скелетные мышцы, кг', min: 0.01, max: 450 },
  { value: 'fatPct', label: 'Жир', title: 'Жир, %', min: 0, max: 100 },
] as const

type Field = (typeof measurementFields)[number]['value']
type Draft = Partial<Record<Field, string>>

function Measurements({
  entries,
  measure: [key, setKey],
  form: [draft, edit],
}: {
  entries: Measurement[]
  measure: Selection<Field>
  form: Selection<Draft | null>
}) {
  const editing = draft !== null
  const trigger = useRef<HTMLButtonElement>(null)
  const first = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const [error, setError] = useState<{ field: Field; message: string }>()
  const data = entries.flatMap((entry) => {
    const value = entry[key]
    return value === undefined ? [] : [{ at: entry.at, value }]
  })
  function close() {
    edit(null)
    setError(undefined)
    requestAnimationFrame(() => trigger.current?.focus())
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    function invalid(field: Field, message: string) {
      setError({ field, message })
      form.querySelector<HTMLInputElement>(`[name="${field}"]`)?.focus()
    }
    const value: Measurement = { at: Date.now(), bodyKg: 0 }
    for (const { value: field, min, max } of measurementFields) {
      const raw = draft?.[field]?.trim()
      if (!raw) {
        if (field === 'bodyKg') return invalid(field, 'Укажите вес тела.')
        continue
      }
      if (!/^\d+(?:[.,]\d{1,2})?$/.test(raw)) return invalid(field, 'Введите число с точностью до сотых.')
      const number = Number(raw.replace(',', '.'))
      if (number < min || number > max) return invalid(field, `Допустимое значение от ${fmt(min)} до ${fmt(max)}.`)
      value[field] = number
    }
    const lean = value.bodyKg * (1 - (value.fatPct ?? 0) / 100)
    if ((value.muscleKg ?? 0) > lean + 1e-8) {
      return invalid('muscleKg', `Масса мышц превышает массу тела без жира (${fmt(lean)} кг). Проверьте замеры.`)
    }
    if (change({ type: 'measure', value })) {
      close()
      setKey('bodyKg')
      toast.success('Замер добавлен')
    }
  }
  return (
    <section className="panel stack np-measures">
      <div className="row between wrap">
        <h2>Замеры тела</h2>
        {!editing && (
          <GlassButton
            ref={trigger}
            icon={<Plus />}
            iconPosition="start"
            onClick={() => {
              edit({})
              requestAnimationFrame(() => first.current?.focus())
            }}
          >
            Добавить
          </GlassButton>
        )}
      </div>
      {editing && (
        <form className="stack" noValidate onSubmit={save}>
          {measurementFields.map((field) => (
            <label key={field.value} className="field">
              {field.title}
              <input
                ref={field.value === 'bodyKg' ? first : undefined}
                name={field.value}
                value={draft[field.value] ?? ''}
                onChange={(event) => {
                  setError(undefined)
                  edit({ ...draft, [field.value]: event.target.value })
                }}
                aria-invalid={error?.field === field.value}
                aria-describedby={error?.field === field.value ? errorId : undefined}
                required={field.value === 'bodyKg'}
                inputMode="decimal"
                placeholder={field.value === 'bodyKg' ? 'Обязательно' : 'Необязательно'}
              />
              {error?.field === field.value && (
                <span className="danger" id={errorId} role="alert">
                  {error.message}
                </span>
              )}
            </label>
          ))}
          <div className="np-measure-actions">
            {entries.length > 0 && (
              <GlassButton type="button" onClick={close}>
                Отмена
              </GlassButton>
            )}
            <GlassButton type="submit" material="tinted" className="bg-[#ac96ff] text-black">
              Сохранить
            </GlassButton>
          </div>
        </form>
      )}
      {entries.length > 0 && (
        <>
          <div>
            <GlassTabs aria-label="Тип замера" options={measurementFields} value={key} onValueChange={setKey} />
          </div>
          <Trend
            data={data}
            color="#67e2c0"
            label={measurementFields.find((field) => field.value === key)!.label}
            unit={key === 'fatPct' ? '%' : 'кг'}
          />
          <details className="np-log">
            <summary>
              Все замеры <ChevronDown size={18} />
            </summary>
            <div className="np-measure-list">
              {[...entries].reverse().map(({ at, bodyKg, muscleKg, fatPct }, index) => (
                <div key={at + '-' + index}>
                  <div className="row between wrap">
                    <span className="muted">{fullDate.format(at)}</span>
                    <strong>{fmt(bodyKg)} кг</strong>
                  </div>
                  <div className="row wrap">
                    {muscleKg !== undefined && <span>Мышцы {fmt(muscleKg)} кг</span>}
                    {fatPct !== undefined && <span>Жир {fmt(fatPct)}%</span>}
                  </div>
                </div>
              ))}
            </div>
          </details>
        </>
      )}
    </section>
  )
}

function SessionLog({ diary, session, equipment }: Omit<Entries, 'history'> & { session: Session }) {
  const [expanded, setExpanded] = useState(false)
  const venue = diary.otherGyms?.length
    ? allGyms(diary).find((gym) => gym.id === (session.gymId ?? 'home'))?.name
    : undefined
  const { endedAt } = session
  const tonnage = useMemo(
    () => (expanded && session.sets.length ? workoutSummary(diary, [session]).tonnage : 0),
    [expanded, diary, session],
  )
  const minutes = Math.round(((session.endedAt ?? session.startedAt) - session.startedAt) / 60_000)
  const exercises = [...new Set(session.sets.map((set) => set.stationId))]
  const warmups = session.sets.filter((set) => set.warmup).length
  return (
    <details className="np-log" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>
        <div className="np-log-day">{new Date(session.startedAt).getDate()}</div>
        <div className="np-log-name">
          <h3>{session.name}</h3>
          {venue && <span className="block wrap-anywhere">{venue}</span>}
          {session.sets.length ? (
            <span>
              {warmups ? `${session.sets.length - warmups} раб. · ${warmups} разм.` : session.sets.length + ' подх.'} ·{' '}
              {minutes || 'менее 1'} мин
            </span>
          ) : (
            <span>Без подходов · {shortTime.format(session.startedAt)}</span>
          )}
        </div>
        <ChevronDown size={18} />
      </summary>
      {expanded && !session.sets.length && (
        <div className="stack np-session">
          <p className="muted">Пустая запись не учитывается в итогах месяца.</p>
          <Confirm
            title="Удалить пустую тренировку?"
            message={'Удалится только запись от ' + fullDate.format(session.startedAt) + '.'}
            verb="Удалить"
            run={() =>
              change({ type: 'discardEmpty', sessionId: session.id, endedAt: session.endedAt }, () =>
                toast.success('Пустая тренировка удалена'),
              )
            }
          >
            <button className="np-remove-session">Удалить пустую тренировку</button>
          </Confirm>
        </div>
      )}
      {expanded && endedAt && session.sets.length > 0 && (
        <div className="stack np-session">
          <div className="row between wrap np-session-actions">
            <strong>{fmt(tonnage)} кг</strong>
            <Confirm
              title="Удалить тренировку?"
              message={`«${session.name}» · ${fullDate.format(session.startedAt)} · ${fmt(tonnage)} кг. Тренировка и все её подходы удалятся без возможности отмены. Статистика пересчитается. Программы и замеры сохранятся.`}
              verb="Удалить"
              run={() =>
                change({ type: 'deleteSession', sessionId: session.id, endedAt }, () =>
                  toast.success('Тренировка удалена'),
                )
              }
            >
              <button type="button" className="np-delete-workout">
                <Trash2 size={16} aria-hidden="true" />
                Удалить тренировку
              </button>
            </Confirm>
          </div>
          {exercises.map((id) => {
            const station = equipment.get(id)
            if (!station) return null
            return (
              <div key={id}>
                <h3>{station.name}</h3>
                {session.sets
                  .filter((set) => set.stationId === id)
                  .map((set) => (
                    <div key={set.id} className="np-set">
                      <div className="np-set-details">
                        <span>
                          {station.equipmentType === 'bodyweight_assisted'
                            ? '−'
                            : station.equipmentType === 'bodyweight_plus'
                              ? '+'
                              : ''}
                          {fmt(set.kg)} кг × {set.reps}
                        </span>
                        <span className="muted">
                          {set.warmup && 'Разминка · '}
                          Усилие · {effortNames[set.effort]}
                        </span>
                        {((station.equipmentType === 'dumbbell' && station.paired !== false) ||
                          station.equipmentType.startsWith('bodyweight')) && (
                          <span className="muted">Нагрузка {fmt(load(station, set.kg, set.bodyKg))} кг</span>
                        )}
                      </div>
                      <EditSet diary={diary} session={session} set={set} />
                    </div>
                  ))}
              </div>
            )
          })}
          <GlassButton icon={<Share2 />} onClick={() => shareSummary(diary, [session], session.name).catch(report)}>
            Итог в PNG
          </GlassButton>
          <SessionReview diary={diary} session={session} />
        </div>
      )}
    </details>
  )
}

type Period = { month: number; day: number | null }
const noSessions: Session[] = []

function History({
  diary,
  history,
  equipment,
  period: [selected, setSelected],
}: Entries & { period: Selection<Period | null> }) {
  const byMonth = useMemo(() => {
    const months = new Map<number, Session[]>()
    for (const entry of [...history].reverse()) {
      const key = monthStart(entry.startedAt)
      if (!months.has(key)) months.set(key, [])
      months.get(key)!.push(entry)
    }
    return months
  }, [history])
  const first = monthStart(history[0].startedAt)
  const last = monthStart(history[history.length - 1].startedAt)
  const latest = Math.max(last, monthStart(Date.now()))
  const at = selected && selected.month >= first && selected.month <= latest ? selected.month : last
  const months = useMemo(() => {
    const keys = [...byMonth.keys()]
    if (!byMonth.has(at)) keys.push(at)
    if (at !== latest && !byMonth.has(latest)) keys.push(latest)
    return keys
      .sort((a, b) => b - a)
      .map((key) => {
        const label = month.format(key)
        return { key, label, value: label }
      })
  }, [byMonth, at, latest])
  const title = month.format(at)
  const sessions = byMonth.get(at) ?? noSessions
  const chooseMonth = (month: number) => setSelected({ month, day: null })
  const selectedDay = selected?.month === at ? selected.day : null
  const selectedDate = selectedDay === null ? null : new Date(selectedDay).getDate()
  const forDay =
    selectedDate === null ? [] : sessions.filter((session) => new Date(session.startedAt).getDate() === selectedDate)
  // A date without visits cannot stay selected after its last workout is deleted.
  const day = forDay.some((session) => session.sets.length) ? selectedDay : null
  const matches = day === null ? sessions : forDay
  const completed = useMemo(() => sessions.filter((s) => s.sets.length > 0), [sessions])
  const { records, tonnage, sets } = useMemo(() => workoutSummary(diary, completed), [diary, completed])
  return (
    <section className="panel np-history">
      <div className="row between wrap">
        <h2>Итоги месяца</h2>
        <div className="np-month-nav">
          <button aria-label="Предыдущий месяц" disabled={at <= first} onClick={() => chooseMonth(monthStart(at, -1))}>
            <ChevronLeft size={19} />
          </button>
          <Picker
            label="Месяц тренировок"
            value={title}
            align="center"
            onChange={(label) => chooseMonth(months.find((option) => option.label === label)!.key)}
            options={months}
          />
          <button aria-label="Следующий месяц" disabled={at >= latest} onClick={() => chooseMonth(monthStart(at, 1))}>
            <ChevronRight size={19} />
          </button>
        </div>
      </div>
      <div className="row between wrap np-total">
        <div>
          <strong>{fmt(Math.round(tonnage))}</strong> кг
          <p className="muted">Общий тоннаж</p>
        </div>
        {completed.length > 0 && (
          <GlassButton
            aria-label="Месяц в PNG"
            icon={<Share2 />}
            onClick={() => shareSummary(diary, completed, 'Итоги за ' + title).catch(report)}
          >
            <span>
              <span className="np-month-prefix">Месяц в </span>PNG
            </span>
          </GlassButton>
        )}
      </div>
      <div className="np-totals">
        {[
          ['Тренировки', completed.length],
          ['Рабочие подходы', sets],
          ['Рекорды e1RM', records],
        ].map(([name, value]) => (
          <div key={name}>
            <strong>{value}</strong>
            <span>{name}</span>
          </div>
        ))}
      </div>
      <Activity diary={diary} month={at} count={completed.length} />
      <Calendar sessions={sessions} month={at} selected={day} select={(day) => setSelected({ month: at, day })} />
      {!sessions.length && <p className="muted">В этом месяце тренировок нет.</p>}
      {matches.map((session) => (
        <SessionLog key={session.id} session={session} diary={diary} equipment={equipment} />
      ))}
    </section>
  )
}

export default function DiaryPage({ diary }: { diary: Diary }) {
  // Compact panels unmount when switching tabs. Retain the draft and graph selections until leaving the diary.
  const period = useState<Period | null>(null)
  const exercise = useState<string | null>(() => useNav.getState().stationId)
  const gym = useState<string | null>(null)
  const metric = useState<Metric>('weight')
  const muscle = useState<Muscle | null>(null)
  const field = useState<Field>('bodyKg')
  const form = useState<Draft | null>(() => (diary.measurements.length ? null : {}))
  const history = useMemo(
    () => diary.sessions.filter((session) => session.endedAt).sort((a, b) => a.startedAt - b.startedAt),
    [diary],
  )
  const equipment = useMemo(() => new Map(stations(diary).map((station) => [station.id, station])), [diary])
  const [section, select] = useState<'history' | 'strength' | 'body'>(() => {
    const selected = useNav.getState().stationId
    if (!diary.measurements.length && equipment.get(selected)?.equipmentType.startsWith('bodyweight')) return 'body'
    return selected &&
      history.some((session) => session.sets.some((set) => set.stationId === selected && countsForStrength(set)))
      ? 'strength'
      : 'history'
  })
  const root = useRef<HTMLDivElement>(null)
  const [compact, setCompact] = useState(false)
  useLayoutEffect(() => {
    const container = root.current!
    const update = () => setCompact(container.clientWidth <= 760)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(container)
    return () => observer.disconnect()
  }, [])
  return (
    <div className="np-diary" ref={root}>
      {compact && (
        <div className="np-diary-tabs">
          <GlassTabs
            aria-label="Раздел дневника"
            value={section}
            onValueChange={select}
            options={[
              { value: 'history', label: 'История' },
              { value: 'strength', label: 'Сила' },
              { value: 'body', label: 'Замеры' },
            ]}
          />
        </div>
      )}
      <div className="np-diary-grid">
        {(!compact || section === 'history') &&
          (history.length ? (
            <History diary={diary} history={history} equipment={equipment} period={period} />
          ) : (
            <section className="panel stack">
              <h2>История тренировок</h2>
              <p className="muted">Здесь появятся итоги первой завершённой тренировки.</p>
              <Activity diary={diary} month={monthStart(Date.now())} count={0} />
            </section>
          ))}
        {(!compact || section !== 'history') && (
          <div className="stack">
            {(!compact || section === 'strength') && (
              <Strength
                diary={diary}
                gym={gym}
                history={history}
                equipment={equipment}
                measure={metric}
                exercise={exercise}
                muscle={muscle}
              />
            )}
            {(!compact || section === 'body') && (
              <Measurements entries={diary.measurements} measure={field} form={form} />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
