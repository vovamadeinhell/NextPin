import { useEffect, useState, useLayoutEffect, useRef } from 'react'
import { Check, ChevronsUp, Clock3, Dumbbell, Layers, Plus, Share2, Timer, Weight } from 'lucide-react'
import { GlassButton, GlassSlideToConfirm, GlassCard } from '@/components/liquid-glass'
import {
  GlassAccordion,
  GlassAccordionTrigger,
  GlassAccordionContent,
  GlassAccordionItem,
} from '@/components/liquid-glass/glass-accordion'
import { toast } from '@/components/liquid-glass/glass-toast'
import type { Diary, Session, Station } from '@/model'
import { active, bodyKg, stations, stoppedForPain, restDeadline } from '@/state'
import { signalRest, enableRestSound } from './restSound'
import { buzz, commit, useJournal } from '@/client'
import { SessionReview } from './SessionReview'
import { shareSummary, workoutSummary } from '@/anatomy'
import { load, muscleNames } from '@/domain'
import { Exercise } from './Exercise'
import { RemoveExercise } from './RemoveExercise'
import { ProgramShortcut, RepeatLast } from './Programs'
import { goalFor, lastWorkout, repRange, nextExercise } from '@/programs'
import { recommendation } from '@/recommendation'
import { go, resetNav, useNav } from './navigation'
import { Confirm, change, date, duration, fmt, report, useClock } from './common'

function Elapsed({ since }: { since: number }) {
  const now = useClock()
  return (
    <span className="row elapsed">
      <Clock3 size={16} />
      {duration(Math.max(0, Math.floor((now - since) / 1000)))}
    </span>
  )
}

type PlanProps = { diary: Diary; session: Session; station: Station }

// Only the expanded panel needs to read past workouts to calculate its target.
function PlanTarget({ diary, session, station }: PlanProps) {
  if (!bodyKg(diary) && station.equipmentType.startsWith('bodyweight')) return 'Сначала укажите вес тела'
  const rec = recommendation(diary, session, station)
  const target = `Цель ${fmt(rec.kg)} кг × ${rec.reps}`
  return session.goals?.[station.id] ? target : `${target} · Отдых ${station.rest} с`
}

function Plan({ diary, session, station }: PlanProps) {
  const equipment = stations(diary)
  const { sets, warmups, tonnage } = workoutSummary(diary, [session])
  const [expanded, expand] = useState<string[]>([])
  const plan = session.stationIds.map((id) => {
    const s = equipment.find((s) => s.id === id)!
    const goal = goalFor(session, s)
    const done = session.sets.filter((set) => set.stationId === id && !set.warmup).length
    return { id, s, goal, done, complete: done >= goal.sets }
  })
  const count = plan.length
  const finished = plan.filter((item) => item.complete).length
  async function finish() {
    commit({ type: 'finish', sessionId: session.id, at: Date.now() })
    resetNav(true)
  }
  function cancel() {
    commit({ type: 'discardEmpty', sessionId: session.id })
    resetNav(true)
    toast.success('Тренировка отменена')
  }
  return (
    <aside className="stack plan" id="exercise-plan" tabIndex={-1} aria-label="План тренировки">
      <section className="panel plan-body">
        <div className="row between">
          <span className="live">
            <i />
            Тренировка идёт
          </span>
          <Elapsed since={session.startedAt} />
        </div>
        <h2>{session.name}</h2>
        <div className="session-totals row wrap">
          <span className="row">
            <Dumbbell size={16} />
            {count} упр.
          </span>
          <span className="row">
            <Layers size={16} />
            {warmups ? sets + ' раб. · ' + warmups + ' разм.' : sets + ' подх.'}
          </span>
          <span className="row">
            <Weight size={16} />
            {fmt(tonnage)} кг
          </span>
        </div>
        <div
          className="progress-track"
          role="progressbar"
          aria-label="Завершённые упражнения"
          aria-valuetext={`Завершено ${finished} из ${count}`}
          aria-valuemax={count}
          aria-valuenow={finished}
        >
          {plan.map(({ id, goal, done }) => (
            <div key={id}>
              <span
                style={{
                  width: Math.min(100, (done / goal.sets) * 100) + '%',
                }}
              />
            </div>
          ))}
        </div>
        <div className="row between plan-heading">
          <h3>План тренировки</h3>
          <div className="row plan-tools">
            <RemoveExercise session={session} equipment={equipment} />
            <GlassButton
              material="tinted"
              className="w-10 bg-[#2d2d3c] !px-0 text-white"
              aria-label="Добавить упражнение"
              icon={<Plus />}
              onClick={() => go('gym')}
            />
          </div>
        </div>
        <div className="station-list">
          <GlassAccordion
            variant="tiles"
            value={expanded}
            onValueChange={(ids) => {
              expand([...ids])
              if (ids[0]) go('workout', ids[0])
            }}
          >
            {plan.map(({ id, s, goal, done, complete }, i) => {
              const stopped = stoppedForPain(session, id)
              const current = station.id === id
              return (
                <GlassAccordionItem value={id} key={id} className="!px-3">
                  <GlassAccordionTrigger className="!items-center !gap-2 !no-underline">
                    <span className={'plan-line ' + (current ? 'current' : '')}>
                      <span className={'plan-num ' + (complete ? 'done' : '')}>
                        {complete ? <Check size={15} /> : String(i + 1).padStart(2, '0')}
                      </span>
                      <span className="plan-name">
                        {s.name}
                        <small>
                          {stopped
                            ? 'Дискомфорт'
                            : session.goals?.[id]
                              ? `${repRange(goal)} повт. · Отдых ${goal.rest} с`
                              : muscleNames[s.primary]}
                        </small>
                      </span>
                      <span className="plan-count">
                        {stopped || done > goal.sets ? done + ' подх.' : `${done}/${goal.sets}`}
                      </span>
                    </span>
                  </GlassAccordionTrigger>
                  <GlassAccordionContent>
                    <span className="plan-details">
                      {stopped ? (
                        'Отмечен дискомфорт. Смените упражнение.'
                      ) : (
                        <PlanTarget diary={diary} session={session} station={s} />
                      )}
                    </span>
                  </GlassAccordionContent>
                </GlassAccordionItem>
              )
            })}
          </GlassAccordion>
        </div>
        {session.sets.length ? (
          <>
            <GlassSlideToConfirm
              shimmer={false}
              hint={false}
              className="finish-slide !text-[clamp(10.5px,3.3cqw,13px)]"
              size="md"
              fillClassName="bg-[#ad94ff] text-[#170e2c]"
              onConfirm={finish}
              onConfirmError={report}
              pendingLabel="Завершение…"
              successLabel="Готово"
              errorLabel="Повторите"
            >
              Проведи для завершения тренировки
            </GlassSlideToConfirm>
            <Confirm
              title="Завершить тренировку?"
              message="Все записанные подходы останутся в дневнике."
              verb="Завершить"
              run={finish}
            >
              <button className="finish-link">Завершить кнопкой</button>
            </Confirm>
          </>
        ) : (
          <Confirm
            title="Отменить тренировку?"
            message="В этой тренировке нет подходов. Убрать её без записи в дневник?"
            verb="Убрать"
            run={cancel}
          >
            <button className="min-h-12 w-full rounded-full bg-white/10 px-3 text-sm font-semibold text-[#ded6fa]">
              Отменить тренировку
            </button>
          </Confirm>
        )}
      </section>
      <Trend diary={diary} station={station} />
    </aside>
  )
}

function Trend({ diary, station }: { diary: Diary; station: Station }) {
  const values = diary.sessions
    .filter((s) => s.endedAt && (s.gymId ?? 'home') === (diary.gym?.id ?? 'home'))
    .flatMap((session) => {
      const loads = session.sets
        .filter((x) => x.stationId === station.id && !x.warmup && x.effort !== 'pain')
        .map((x) => load(station, x.kg, x.bodyKg))
      return loads.length ? [Math.max(...loads)] : []
    })
    .slice(-10)
  if (values.length < 2) return null
  const low = Math.min(...values),
    high = Math.max(...values)
  const diff = values.at(-1)! - values[0]
  const points = values.map((v, i) => [
    (i * 130) / (values.length - 1),
    44 - (36 * (v - low)) / Math.max(1, high - low),
  ])
  return (
    <button className="panel trend row between" onClick={() => go('diary', station.id)}>
      <span>
        <b>Динамика нагрузки</b>
        <small>За {values.length} тренировок</small>
        <strong>
          {diff > 0 ? '+' : ''}
          {fmt(diff)} кг
        </strong>
      </span>
      <svg aria-hidden viewBox="-4 0 138 56">
        <defs>
          <linearGradient id="spark" x2="0" y2="1">
            <stop stopColor="#b098ff" stopOpacity=".45" />
            <stop offset="1" stopColor="#ad94ff" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={'M0 55L' + points.join(' ') + 'L130 55Z'} fill="url(#spark)" />
        <polyline fill="none" stroke="#b098ff" strokeWidth="2.3" strokeLinejoin="round" points={points.join(' ')} />
        <circle cx="130" cy={points.at(-1)![1]} fill="#bca9ff" r="3.5" />
      </svg>
    </button>
  )
}

export function Workout({ diary }: { diary: Diary }) {
  const session = active(diary)
  const selected = useNav((n) => n.stationId)
  if (!session) {
    const last = lastWorkout(diary)
    const sum = workoutSummary(diary, last ? [last] : [])
    return (
      <section className="finished stack">
        <h1>{last ? 'Тренировка завершена' : 'Первая тренировка'}</h1>
        {last ? (
          <>
            <GlassCard className="p-5">
              <h2>
                {last.name} · {date(last.startedAt)}
              </h2>
              <div className="recap">
                <strong>{fmt(sum.tonnage)} кг</strong>
                <div className="recap-details">
                  <span>
                    <b>
                      {duration(Math.max(0, Math.round(((last.endedAt ?? last.startedAt) - last.startedAt) / 1000)))}
                    </b>
                    Время
                  </span>
                  <span>
                    <b>{sum.sets}</b>
                    {sum.warmups ? 'Рабочие' : 'Подходы'}
                  </span>
                  <span>
                    <b>{sum.records}</b>Рекорды
                  </span>
                </div>
              </div>
              {sum.warmups > 0 && <small>Разминочные подходы · {sum.warmups}</small>}
            </GlassCard>
            <div className="recap-actions">
              <GlassButton icon={<Share2 />} onClick={() => void shareSummary(diary, [last], last.name).catch(report)}>
                Итоги PNG
              </GlassButton>
              <GlassButton onClick={() => go('diary')}>Дневник</GlassButton>
            </div>
          </>
        ) : (
          <>
            <p>Выберите программу или добавьте первое упражнение из зала.</p>
            {diary.sessions.length > 0 && (
              <button className="text-btn" onClick={() => go('diary', '')}>
                Показать записи без подходов · {diary.sessions.length}
              </button>
            )}
          </>
        )}
        {last && <RepeatLast diary={diary} />}
        <div className="row">
          <GlassButton
            size="lg"
            material="tinted"
            className="min-w-0 flex-[1.2] !px-1 !text-[clamp(12px,3.75cqw,14px)] bg-[#b19aff] text-[#170e2c]"
            onClick={() => go('gym')}
          >
            {last ? 'Новая тренировка' : 'Выбрать программу'}
          </GlassButton>
          <ProgramShortcut diary={diary} />
        </div>
        {last && <SessionReview key={last.id} diary={diary} session={last} featured />}
      </section>
    )
  }
  const id = session.stationIds.includes(selected) ? selected : session.stationIds[0]
  const station = stations(diary).find((s) => s.id === id)!
  return (
    <div className="training">
      <Exercise session={session} diary={diary} station={station} />
      <Plan session={session} diary={diary} station={station} />
    </div>
  )
}
export function Rest() {
  const until = useNav((n) => n.restUntil)
  return until ? <RunningRest until={until} /> : null
}
function updateRest(until: number, action: 'elapsed' | 'shorten' | 'extend' | 'skip') {
  const nav = useNav.getState()
  const diary = useJournal.getState().diary
  const session = active(diary)
  const latest = session?.sets.at(-1)
  if (nav.restUntil !== until || !session || !latest || restDeadline(diary) !== until) return

  if (action !== 'elapsed') {
    const end = action === 'skip' ? 0 : until + (action === 'shorten' ? -15000 : 30000)
    if (end > latest.at + 3600000) {
      toast('Максимальный отдых — один час')
      return
    }
    // Reaching zero cancels the queued Telegram alert. Only an explicit skip
    // should also suppress local completion signals and the next exercise.
    const deadline = end > Date.now() ? end : 0
    if (!change({ type: 'adjustRest', sessionId: session.id, setId: latest.id, until: deadline })) return
    if (deadline || action === 'skip') return
  }

  useNav.setState({ restUntil: 0 })
  const equipment = stations(diary)
  const station = equipment.find((s) => s.id === nav.stationId)
  const busy = document.querySelector('[data-slot="popover-trigger"][aria-expanded="true"], [role="dialog"]')
  const next = station && !nav.stay && !busy && nextExercise(session, station, equipment)
  if (next) {
    if (nav.page === 'workout') go('workout', next.id)
    else useNav.setState({ stationId: next.id, stay: true })
  }
  toast.success('Отдых завершён', next ? { description: 'Далее · ' + next.name } : undefined)
  buzz('rest')
  signalRest()
}
function RunningRest({ until }: { until: number }) {
  const [expanded, expand] = useState(false)
  const keepVisible = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (expanded) keepVisible.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    keepVisible.current = null
  }, [expanded])
  function toggle() {
    const advice = document.querySelector('.advice')
    const rect = advice?.getBoundingClientRect()
    const edge = document.querySelector('.app-scroll')?.getBoundingClientRect().bottom
    if (!expanded && advice && rect && edge && rect.top >= 0 && rect.bottom <= edge + 1) keepVisible.current = advice
    enableRestSound()
    expand(!expanded)
  }
  const now = useClock()
  const seconds = Math.max(0, Math.ceil((until - now) / 1000))
  useEffect(() => {
    if (seconds === 0) updateRest(until, 'elapsed')
  }, [until, seconds])
  return (
    <div className="rest-anchor">
      <div className={'rest ' + (expanded ? 'open' : '')}>
        <button aria-expanded={expanded} aria-label="Таймер отдыха" className="row rest-toggle" onClick={toggle}>
          <Timer size={18} />
          Отдых{' '}
          <b role="timer">
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
          </b>
          <ChevronsUp size={16} />
        </button>
        {expanded && (
          <div className="row rest-controls">
            <GlassButton onClick={() => updateRest(until, 'shorten')}>−15 с</GlassButton>
            <GlassButton onClick={() => updateRest(until, 'extend')}>+30 с</GlassButton>
            <GlassButton onClick={() => updateRest(until, 'skip')}>Пропустить</GlassButton>
          </div>
        )}
      </div>
    </div>
  )
}
