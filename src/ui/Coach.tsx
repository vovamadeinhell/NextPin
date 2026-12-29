import { useMemo, useState } from 'react'
import { Sparkles, ChevronDown, X } from 'lucide-react'
import { GlassButton } from '@/components/liquid-glass'
import { toast } from '@/components/liquid-glass/glass-toast'
import { type Diary, type Program, type CoachProfile, programSchema, coachSchema } from '@/model'
import { uid, useJournal, useRemaining } from '@/client'
import { active, currentGym, stations } from '@/state'
import { answerSource, askAssistant, assistantMode, assistantName, canAnalyze } from '@/assistant'
import { coachPlan, defaultCoach, weeklyReport } from '@/domain/coach'
import { deloadSuggestion } from '@/domain/trainingTrend'
import { muscleNames } from '@/domain/catalog'
import { programSession, repRange } from '@/programs'
import { recommendation } from '@/recommendation'
import { change, fmt, date } from './common'
import { Picker } from './Dropdown'
import { openPrograms } from './navigation'
import './coach.css'

const goalLabels = { strength: 'Сила', growth: 'Рост мышц', fitness: 'Общая форма' }
const byKey = (obj: Record<string, string>) => Object.entries(obj).map(([value, label]) => ({ value, label }))

export function CoachAsk({
  diary,
  task,
  programId,
  onPlan,
}: {
  diary: Diary
  task: 'plan' | 'prepare' | 'week'
  programId?: string
  onPlan?: (items: Program[]) => void
}) {
  const { local, problem, notice } = assistantMode(useRemaining(), diary.aiModel)
  const [pending, wait] = useState(false)
  const [result, show] = useState<{ diary: Diary; message: string }>()
  const ready = useJournal((s) => s.status === 'ready' && !s.count)
  const coach = local ? 'Qwen' : assistantName
  const label = task === 'plan' ? 'Подобрать план' : task === 'week' ? 'Разобрать неделю' : 'Совет перед стартом'
  if (!canAnalyze || !diary.sessions.some((s) => s.endedAt && s.sets.some((set) => !set.warmup))) return null
  if (!diary.aiConsent) return <small>Для совета ИИ разрешите анализ дневника в настройках.</small>
  async function ask() {
    wait(true)
    show(undefined)
    try {
      const response = await askAssistant({ coach: task, programId })
      if (useJournal.getState().diary !== diary) return
      const sources = response.sourceSessionIds.map((id) => diary.sessions.find((s) => s.id === id && s.endedAt))
      if (!sources.length || sources.some((s) => !s)) throw Error('Проверьте актуальность дневника.')
      if (onPlan) {
        const plans = programSchema.array().min(1).max(4).parse(response.plan)
        const available = new Set(
          stations(diary)
            .filter((s) => !diary.hidden.includes(s.id) && !diary.coach?.avoid.includes(s.id))
            .map((s) => s.id),
        )
        if (!plans.every((p) => p.exercises.every((x) => available.has(x.stationId))))
          throw Error('Состав зала изменился. Повторите подбор.')
        onPlan(plans)
      }
      show({
        diary,
        message:
          response.answer + '\n' + answerSource(response) + ' · ' + sources.map((s) => date(s!.startedAt)).join(', '),
      })
    } catch (e) {
      show({ diary, message: e instanceof Error ? e.message : 'Попробуйте ещё раз.' })
    } finally {
      wait(false)
    }
  }
  return (
    <div className="coach-ask">
      {!problem && (
        <button type="button" disabled={!ready || pending} className="text-btn row" onClick={() => void ask()}>
          <Sparkles size={16} />
          {pending ? 'Подбираю…' : label + ' · ' + coach}
        </button>
      )}
      <small>
        {problem ?? notice ?? 'Один запрос. В облако могут уйти цель, график, группы мышц и записи до десяти занятий.'}
      </small>
      {result?.diary === diary && <p role="status">{result.message}</p>}
    </div>
  )
}

function Week({ diary }: { diary: Diary }) {
  const { current, summary, most, least, note } = useMemo(() => weeklyReport(diary, Date.now()), [diary])
  return (
    <div className="coach-week">
      <h3>Последние 7 дней</h3>
      {!!current.sets && (
        <div className="coach-numbers">
          {[
            [current.sessions, 'тренировок'],
            [current.sets, 'раб. подходов'],
            [fmt(current.tonnage), 'кг'],
          ].map(([v, label]) => (
            <div key={label}>
              <b>{v}</b>
              <small>{label}</small>
            </div>
          ))}
        </div>
      )}
      <p>{summary}</p>
      {most.length > 0 && (
        <>
          <p>Больше нагрузки · {most.map((m) => muscleNames[m]).join(', ')}</p>
          <p>Меньше нагрузки · {least.map((m) => muscleNames[m]).join(', ')}</p>
          <small>{note}</small>
        </>
      )}
      {!!current.sets && <CoachAsk task="week" diary={diary} />}
    </div>
  )
}

export function Deload({ diary }: { diary: Diary }) {
  const [now] = useState(Date.now)
  const enabled = (diary.deloadUntil ?? 0) > now
  const reason = useMemo(() => deloadSuggestion(diary, now), [diary, now])
  return (
    <div className="coach-light">
      <h3>Облегчённая неделя{enabled && ' · до ' + date(diary.deloadUntil!)}</h3>
      {reason && <p>{reason}</p>}
      <small>
        Для новых тренировок на 7 дней. Старт на шаг легче, если это возможно, и минимум повторов по плану. Текущая
        тренировка не изменится.
      </small>
      <button
        className="text-btn"
        onClick={() => change({ type: 'deload', until: enabled ? 0 : Date.now() + 7 * 86400000 })}
      >
        {enabled ? 'Вернуть обычную нагрузку' : 'Включить на 7 дней'}
      </button>
    </div>
  )
}

function Planner({ diary }: { diary: Diary }) {
  const [profile, set] = useState<CoachProfile>(diary.coach ?? defaultCoach)
  const [preview, show] = useState<{ diary: Diary; plans: Program[] }>()
  const plans = preview?.diary === diary ? preview.plans : undefined
  const equipment = useMemo(() => stations(diary), [diary])
  const names = new Map(equipment.map((s) => [s.id, s.name]))
  const avoid = equipment.filter((s) => !diary.hidden.includes(s.id) && !profile.avoid.includes(s.id))
  const changed = JSON.stringify(coachSchema.parse(profile)) !== JSON.stringify(diary.coach)
  const dirty = diary.coach ? changed : JSON.stringify(profile) !== JSON.stringify(defaultCoach)
  function update(patch: Partial<CoachProfile>) {
    show(undefined)
    set({ ...profile, ...patch })
  }
  function save() {
    if (!plans?.length) return
    const programs = plans.map((p) => ({ ...p, id: uid() }))
    change({ type: 'savePlan', profile, programs }, () => {
      toast.success('План добавлен в «Мои программы»')
      openPrograms(programs[0].id)
      requestAnimationFrame(() =>
        document.getElementById('personal-' + programs[0].id)?.scrollIntoView({ block: 'start' }),
      )
    })
  }
  const locked = !!active(diary)
  const limit = (diary.programs?.length ?? 0) + profile.days > 100
  return (
    <div className="coach-form">
      <h3>План на неделю</h3>
      <div className="field">
        Цель
        <Picker
          label="Цель тренировок"
          options={byKey(goalLabels)}
          value={profile.goal}
          onChange={(goal) => update({ goal: coachSchema.shape.goal.parse(goal) })}
        />
      </div>
      <div className="coach-pair">
        <div className="field">
          Дней в неделю
          <Picker
            label="Дней в неделю"
            options={[1, 2, 3, 4].map((n) => ({ value: String(n), label: String(n) }))}
            value={String(profile.days)}
            onChange={(v) => update({ days: coachSchema.shape.days.parse(+v) })}
          />
        </div>
        <div className="field">
          Время
          <Picker
            label="Время занятия"
            align="end"
            options={[30, 45, 60, 90].map((n) => ({ value: String(n), label: n + ' мин' }))}
            value={String(profile.minutes)}
            onChange={(v) => update({ minutes: coachSchema.shape.minutes.parse(+v) })}
          />
        </div>
      </div>
      <div className="field">
        Приоритет
        <Picker
          label="Приоритетная группа"
          value={profile.focus ?? ''}
          options={[{ value: '', label: 'Без акцента' }, ...byKey(muscleNames)]}
          onChange={(v) => update({ focus: coachSchema.shape.focus.parse(v || undefined) })}
        />
      </div>
      {!!avoid.length && (
        <div className="field">
          Исключить из подбора
          <Picker
            label="Исключить упражнение"
            search="Название упражнения"
            value=""
            options={avoid.map((s) => ({ value: s.id, label: s.name, keywords: s.aliases }))}
            onChange={(key) => update({ avoid: [...profile.avoid, key] })}
          >
            Выбрать упражнение <ChevronDown size={15} />
          </Picker>
        </div>
      )}
      {profile.avoid.map((id) => (
        <button
          className="row between text-btn"
          key={id}
          onClick={() => update({ avoid: profile.avoid.filter((x) => x !== id) })}
          aria-label={'Вернуть в подбор · ' + names.get(id)}
        >
          {names.get(id)}
          <X size={16} />
        </button>
      ))}
      <small>
        Зал «{currentGym(diary).name}». Сначала предложим избранные и знакомые движения. Изменить готовые тренировки
        можно после сохранения.
      </small>
      {changed && (
        <button
          className="text-btn"
          onClick={() => change({ type: 'coach', profile }, () => toast.success('Предпочтения сохранены'))}
        >
          Запомнить предпочтения
        </button>
      )}
      <GlassButton onClick={() => show({ diary, plans: coachPlan(diary, profile, Date.now()) })}>
        Составить план без ИИ
      </GlassButton>
      {!dirty ? (
        <CoachAsk task="plan" diary={diary} onPlan={(plans) => show({ diary, plans })} />
      ) : (
        canAnalyze && <small>Сохраните предпочтения, чтобы ИИ подобрал вариант по дневнику.</small>
      )}
      {plans &&
        (!plans.length ? (
          <p className="warning">Нет доступных упражнений. Проверьте зал, исключения и замеры веса тела.</p>
        ) : (
          <>
            <h3>Предпросмотр</h3>
            {plans.map((p) => (
              <div key={p.id} className="coach-day">
                <b>{p.name}</b>
                {p.exercises.map((item) => (
                  <div key={item.stationId}>
                    <span>{names.get(item.stationId)}</span>
                    <span>
                      {item.sets} × {repRange(item)}
                    </span>
                  </div>
                ))}
              </div>
            ))}
            {locked || limit ? (
              <small>
                {locked
                  ? 'Для сохранения плана завершите тренировку.'
                  : 'Недостаточно места. Можно сохранить до 100 программ.'}
              </small>
            ) : (
              <GlassButton material="tinted" className="bg-[#b19aff] text-[#170e2c]" onClick={save}>
                Сохранить план
              </GlassButton>
            )}
          </>
        ))}
    </div>
  )
}

export function Coach({ diary }: { diary: Diary }) {
  const [open, toggle] = useState(false)
  const [section, select] = useState('plan')
  return (
    <section className="panel coach">
      <button className="coach-toggle row" aria-expanded={open} onClick={() => toggle(!open)}>
        <Sparkles />
        <span>
          Персональный тренер<small>Мой план · Анализ недели · Нагрузка</small>
        </span>
        <ChevronDown size={18} />
      </button>
      {open && (
        <>
          <div className="coach-tabs">
            {[
              ['plan', 'План'],
              ['week', 'Неделя'],
              ['light', 'Нагрузка'],
            ].map(([k, v]) => (
              <button key={k} aria-pressed={section === k} onClick={() => select(k)}>
                {v}
              </button>
            ))}
          </div>
          <div hidden={section !== 'plan'}>
            <Planner key={currentGym(diary).id} diary={diary} />
          </div>
          {section === 'week' && <Week diary={diary} />}
          {section === 'light' && <Deload diary={diary} />}
        </>
      )}
    </section>
  )
}

export function StartAdvice({ diary, program }: { diary: Diary; program: Program }) {
  const [open, toggle] = useState(false)
  const suggestions = useMemo(() => {
    if (!open) return []
    const now = Date.now()
    const session = {
      ...programSession(program, 'preview', now),
      gymId: currentGym(diary).id,
      deload: (diary.deloadUntil ?? 0) > now,
    }
    const equipment = new Map(stations(diary).map((s) => [s.id, s]))
    return program.exercises.map((x) => {
      const station = equipment.get(x.stationId)!
      const hint = recommendation(diary, session, station)
      const unit =
        station.equipmentType === 'bodyweight_assisted'
          ? 'противовес '
          : station.equipmentType === 'bodyweight_plus'
            ? 'доп. '
            : ''
      return { station, hint, unit }
    })
  }, [diary, program, open])
  return (
    <div className="coach-start">
      <button className="text-btn row" aria-expanded={open} onClick={() => toggle(!open)}>
        Рабочие веса и подсказки <ChevronDown size={16} />
      </button>
      {open && (
        <>
          {suggestions.map(({ station: s, hint: h, unit }) => (
            <div key={s.id}>
              <b>{s.name}</b>
              {(!s.equipmentType.startsWith('bodyweight') || diary.measurements.length > 0) && (
                <span>
                  {' '}
                  · {unit}
                  {fmt(h.kg)} кг × {h.reps}
                </span>
              )}
              <small>{h.reason}</small>
            </div>
          ))}
          <CoachAsk task="prepare" programId={program.id} diary={diary} />
        </>
      )}
    </div>
  )
}
