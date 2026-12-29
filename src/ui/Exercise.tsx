import { recommendation } from '@/recommendation'
import { useEffect, useRef, useMemo } from 'react'
import { Check, ChevronDown, CircleAlert, Flame, Minus, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react'
import {
  GlassButton,
  GlassActionButton,
  GlassTabs,
  GlassButtonGroup,
  GlassButtonGroupItem,
} from '@/components/liquid-glass'
import { Switch } from '@/components/liquid-glass/controls/Switch'
import { toast } from '@/components/liquid-glass/glass-toast'
import { Figure } from '@/anatomy'
import { buzz, commit, uid, useJournal } from '@/client'
import { active, bodyKg, stations } from '@/state'
import { goalFor, repRange, previousWorkEntry, nextExercise } from '@/programs'
import { weights, effortNames, muscleNames } from '@/domain'
import { manualAllowed, matrixSetting, matrixSettings, roundedKg, supportsStack } from '@/domain/stack'
import { effortSchema, type Diary, type Session, type Station, type WorkoutSet } from '@/model'
import { change, date, fmt, report, typeNames } from './common'
import { Swap, Seat, Plates, effectiveLabel } from './Setup'
import { clearDraft, edit, go, useNav } from './navigation'
import { EditSet, weightLabel } from './EditSet'
import { enableRestSound } from './restSound'
import { Picker } from './Dropdown'
import { StackSettings } from './StackSettings'

const colors = { easy: '#73e4c1', work: '#beaaff', failure: '#ffd180', pain: '#ff958d' }
const efforts = effortSchema.options.map((value) => ({
  value,
  label: (
    <span className="effort-label">
      <i style={{ background: colors[value] }} />
      {effortNames[value]}
    </span>
  ),
}))
function NumberPicker({
  label,
  value,
  choices,
  changeValue,
  unit,
  manual,
}: {
  label: string
  value: number
  choices: number[]
  changeValue: (v: number) => void
  unit?: string
  manual?: { station: Station; bodyKg: number }
}) {
  return (
    <Picker
      className="number-picker"
      label={label}
      numbers={choices}
      value={String(value)}
      unit={unit}
      manual={manual}
      onChange={(v) => changeValue(+v)}
      align="center"
    >
      <span className="stat-label">
        {label}
        {manual && <Pencil size={12} aria-hidden />}
      </span>
      <span className="stat-number" data-length={String(value).length}>
        <span
          key={value}
          className="motion-safe:transition-opacity motion-safe:duration-100 motion-safe:starting:opacity-80"
        >
          {value}
        </span>
        {unit && <span>{unit}</span>}
        <ChevronDown size={16} />
      </span>
    </Picker>
  )
}

const repChoices = Array.from({ length: 100 }, (_, i) => i + 1)
type ExerciseProps = { diary: Diary; session: Session; station: Station }

function SetEntry({
  diary: d,
  session,
  station: s,
  sets,
  next,
  swap,
  onSaved,
}: ExerciseProps & {
  sets: WorkoutSet[]
  next: ReturnType<typeof recommendation>
  swap: (to: Station, value: number, reps: number) => void
  onSaved: () => void
}) {
  const id = s.id
  const type = s.equipmentType
  const key = session.id + '_' + id
  const goal = goalFor(session, s)
  const planned = !!session.goals?.[id]
  const body = bodyKg(d)
  const grid = useMemo(() => weights(s, body), [s, body])
  const stored = useNav((n) => n.drafts[key])
  const draft =
    stored && (grid.includes(stored.kg) || (stored.manualWeight && manualAllowed(s, stored.kg, body)))
      ? stored
      : { kg: next.kg, reps: next.reps, effort: 'work' as const }
  const { kg, reps, effort, warmup } = draft
  const previous = previousWorkEntry(d, id, session.startedAt)
  const completed = sets.filter((set) => !set.warmup).length
  const manualWeight = !grid.includes(kg) && manualAllowed(s, kg, body)
  const profile = s.stackProfile
  const step = profile?.kind === 'metric' ? profile.stepKg : (s.stepKg ?? (type === 'cable' ? 2.5 : 5))
  const micro = profile?.kind === 'metric' ? profile.microKg : profile ? undefined : s.microKg
  const start = profile?.kind === 'metric' ? profile.startKg : 0
  const isMicro = Math.round((kg - start) * 100) % Math.round(step * 100) !== 0
  const microTarget = roundedKg(kg + (isMicro ? -1 : 1) * (micro ?? 0))
  const setting = matrixSetting(s, kg)
  // Pin changes keep the dial in place. At a manual weight, offer real neighbours on both sides.
  const pins = setting
    ? matrixSettings(s)
        .filter((m) => m.dialLb === setting.dialLb && grid.includes(m.kg))
        .map((m) => m.kg)
    : grid
  const before = pins.findLastIndex((n) => n < kg)
  const after = pins.findIndex((n) => n > kg)
  const jumps = [pins[before - 1], pins[before], pins[after], after < 0 ? undefined : pins[after + 1]]
  const compact =
    manualWeight || jumps.some((target) => target !== undefined && String(Math.abs(roundedKg(target - kg))).length > 4)
  const steps = compact ? [pins[before], pins[after]] : jumps
  function adjust(value: number) {
    const manualWeight = !grid.includes(value)
    if (manualWeight && !manualAllowed(s, value, body)) return
    buzz('step')
    edit(key, { ...draft, kg: value, manualWeight })
  }
  async function record() {
    const set: WorkoutSet = {
      id: uid(),
      at: Date.now(),
      stationId: id,
      kg,
      reps,
      bodyKg: body,
      effort,
      ...(manualWeight && { manualWeight }),
      ...(warmup && { warmup }),
    }
    commit({ type: 'log', sessionId: session.id, set })
    clearDraft(key)
    if (effort !== 'pain') enableRestSound()
    buzz('log')
    onSaved()
  }
  return (
    <div className="exercise-body">
      <div className="between row wrap">
        <div className="set-title row">
          <h2>
            {warmup ? 'Разминка' : 'Подход ' + (completed + 1)}
            {!warmup && planned && completed < goal.sets && ` из ${goal.sets}`}
          </h2>
          <span>
            {warmup ? 'Вне плана' : planned && completed >= goal.sets ? 'Сверх плана' : `${repRange(goal)} повт.`}
          </span>
        </div>
        <Swap key={s.id} station={s} diary={d} kg={kg} select={(to, value) => swap(to, value, reps)} />
      </div>
      {!completed && grid.length > 0 && (previous || session.deload) && <small className="muted">{next.reason}</small>}
      {grid.length === 0 && !manualWeight ? (
        <div className="stack">
          <p>
            {body
              ? 'На шкале нет противовеса легче вас. Введите вес вручную или измените шкалу.'
              : 'Сначала укажите вес тела в дневнике.'}
          </p>
          {body ? (
            <>
              <Picker
                label="Противовес"
                numbers={grid}
                manual={{ station: s, bodyKg: body }}
                value=""
                onChange={(v) => adjust(+v)}
              >
                Ввести противовес
              </Picker>
              <StackSettings station={s} diary={d} />
              <GlassButton onClick={() => go('gym')}>Выбрать тренажёр</GlassButton>
            </>
          ) : (
            <GlassButton onClick={() => go('diary', id)}>Открыть дневник</GlassButton>
          )}
        </div>
      ) : (
        <>
          <div className="set-options">
            {previous && (
              <div className="previous-result">
                <span>В прошлый раз · {date(previous.startedAt)}</span>
                <b>
                  {fmt(previous.set.kg)} кг × {previous.set.reps}
                  {previous.set.effort === 'pain' && ' · Дискомфорт'}
                </b>
              </div>
            )}
            <button
              type="button"
              aria-pressed={!!warmup}
              className="row warmup-toggle"
              onClick={() => edit(key, { ...draft, warmup: !warmup })}
            >
              {warmup ? <Check size={16} /> : <Flame size={16} />} Разминка
            </button>
          </div>
          <div className="stats">
            <div className="stat">
              <NumberPicker
                label={weightLabel(type)}
                choices={grid}
                value={kg}
                changeValue={adjust}
                unit="кг"
                manual={{ station: s, bodyKg: body }}
              />
              <GlassButtonGroup aria-label="Шаг веса" material="tinted" className="w-full bg-[#353643] text-white">
                {steps.map((target, i) => {
                  const diff = target === undefined ? null : roundedKg(target - kg)
                  const down = i < steps.length / 2
                  const label = diff === null ? (down ? '−' : '+') : (diff > 0 ? '+' : '−') + Math.abs(diff)
                  return (
                    <GlassButtonGroupItem
                      key={i}
                      className={label.length > 4 ? 'flex-1 !px-0 long-step' : 'flex-1 !px-0'}
                      disabled={target === undefined}
                      aria-label={diff === null ? (down ? 'Минимальный вес' : 'Максимальный вес') : label + ' кг'}
                      onClick={() => target !== undefined && adjust(target)}
                    >
                      {label}
                    </GlassButtonGroupItem>
                  )
                })}
              </GlassButtonGroup>
            </div>
            <div className="stat">
              <NumberPicker
                label="Повторы"
                choices={repChoices}
                value={reps}
                changeValue={(value) => edit(key, { ...draft, reps: value })}
              />
              <GlassButtonGroup
                aria-label="Изменить повторы"
                material="tinted"
                className="w-full bg-[#353643] text-white"
              >
                <GlassButtonGroupItem
                  className="flex-1"
                  disabled={reps <= 1}
                  aria-label="На повтор меньше"
                  onClick={() => edit(key, { ...draft, reps: reps - 1 })}
                >
                  <Minus />
                </GlassButtonGroupItem>
                <GlassButtonGroupItem
                  className="flex-1"
                  disabled={reps >= 100}
                  aria-label="На повтор больше"
                  onClick={() => edit(key, { ...draft, reps: reps + 1 })}
                >
                  <Plus />
                </GlassButtonGroupItem>
              </GlassButtonGroup>
            </div>
          </div>
          {(supportsStack(s) || manualWeight) && (
            <div className="weight-tools">
              {manualWeight ? (
                <span className="manual-badge">Введено вручную</span>
              ) : setting ? (
                <span>
                  Штырь <b>{setting.pinLb} lb</b> · {fmt(setting.pinKg)} кг
                </span>
              ) : (
                micro && (
                  <div className="micro">
                    <Switch
                      size="sm"
                      label={'Микровес +' + micro + ' кг'}
                      theme="dark"
                      color="#9473ef"
                      checked={isMicro}
                      onChange={() => adjust(microTarget)}
                      disabled={!grid.includes(microTarget)}
                    />
                  </div>
                )
              )}
              <StackSettings station={s} diary={d} />
            </div>
          )}
          {setting && (
            <div className="matrix-dial" role="group" aria-label="Добавка на колесе">
              {matrixSettings(s)
                .filter((m) => m.pinLb === setting.pinLb)
                .map((m) => (
                  <button
                    key={m.dialLb}
                    type="button"
                    disabled={!grid.includes(m.kg)}
                    aria-pressed={m.kg === kg}
                    onClick={() => adjust(m.kg)}
                  >
                    {m.dialLb > 0 ? '+' : ''}
                    {fmt(m.dialLb)} lb
                  </button>
                ))}
            </div>
          )}
          {!manualWeight && ['plate_loaded', 'smith', 'barbell'].includes(type) && <Plates station={s} kg={kg} />}
          {effectiveLabel(s, kg, body) && <p className="muted">{effectiveLabel(s, kg, body)}</p>}
          <div className="efforts">
            <h3>Усилие</h3>
            <GlassTabs
              aria-label="Усилие"
              className="effort-tabs w-full [&_button]:flex-1 [&_button]:!px-0"
              highlightClassName="bg-[#554779]"
              options={efforts}
              value={effort}
              onValueChange={(effort) => edit(key, { ...draft, effort })}
            />
          </div>
          {effort === 'pain' && (
            <p className="row warning" role="status">
              <CircleAlert size={18} />
              Прервите упражнение и выберите щадящую замену без дискомфорта.
            </p>
          )}
          <GlassActionButton
            key={key}
            material="tinted"
            size="lg"
            className="record w-full justify-center bg-[#b19aff] text-[#170e2c]"
            pendingLabel="Сохранение…"
            successLabel="Записано"
            errorLabel="Повторить"
            resetAfter={1600}
            onAction={record}
            onActionError={report}
          >
            {warmup ? 'Записать разминку' : 'Записать подход'}
          </GlassActionButton>
        </>
      )}
    </div>
  )
}

export function Exercise({ diary: d, session, station: s }: ExerciseProps) {
  const id = s.id
  const type = s.equipmentType
  const all = stations(d)
  const sets = session.sets.filter((x) => x.stationId === id)
  const stop = sets.find((set) => set.effort === 'pain')
  const advancing = useNav((n) => !!n.restUntil && !n.stay)
  const upcoming = advancing && nextExercise(session, s, all)
  const next = useMemo(() => (stop ? null : recommendation(d, session, s)), [d, session, s, stop])
  const header = useRef<HTMLHeadingElement>(null)
  const recommendationPanel = useRef<HTMLElement>(null)
  const prev = useRef(id)
  useEffect(() => {
    if (prev.current !== id) {
      header.current?.focus({ preventScroll: true })
      prev.current = id
    }
  }, [id])
  function swap(to: Station, value: number, reps?: number) {
    change({ type: 'swap', from: id, to: to.id, sessionId: session.id }, () => {
      const updated = useJournal.getState().diary
      edit(session.id + '_' + to.id, {
        reps: reps ?? recommendation(updated, active(updated), to).reps,
        kg: value,
        effort: 'work',
      })
      go('workout', to.id)
      toast('Тренажёр заменён', {
        description: to.name,
        action: {
          label: 'Отменить',
          onAction: () => {
            change({ type: 'swap', from: to.id, to: id, sessionId: session.id }, () => go('workout', id))
          },
        },
      })
    })
  }
  function remove(set: WorkoutSet) {
    change({ type: 'remove', sessionId: session.id, setId: set.id }, () => {
      clearDraft(session.id + '_' + set.stationId)
      if (session.sets.at(-1)?.id === set.id) useNav.setState({ restUntil: 0 })
      toast('Подход удалён', {
        action: {
          label: 'Отменить',
          onAction: () => {
            change({ type: 'restore', set, sessionId: session.id })
          },
        },
      })
    })
  }
  return (
    <div className="stack exercise-col">
      <section className="exercise">
        <div className="hero">
          <div className="art" aria-hidden key={id}>
            {d.photos?.[id] ? (
              <img className="exercise-photo" src={d.photos[id]} alt="" />
            ) : id === 'chest-press' ? (
              <img src="./chest.webp" alt="" />
            ) : (
              <Figure
                primary={s.primary}
                secondary={s.secondary}
                crop={
                  ['chest', 'frontDelt', 'sideDelt', 'rearDelt', 'upperBack', 'lats', 'biceps', 'triceps'].includes(
                    s.primary,
                  )
                    ? 'upper'
                    : undefined
                }
              />
            )}
          </div>
          <div className="hero-info">
            <h1 ref={header} tabIndex={-1}>
              {s.name}
            </h1>
            <div className="tags">
              {muscleNames[s.primary]} <i /> {typeNames[type]}
            </div>
            {!stop && <Seat key={s.id} station={s} setup={d.setups[id] ?? {}} />}
          </div>
        </div>
        {stop ? (
          <section ref={recommendationPanel} className="exercise-body exercise-stop" tabIndex={-1}>
            <div role="status">
              <h2 className="row warning">
                <CircleAlert size={20} aria-hidden />
                Смените упражнение
              </h2>
              <p>
                Вы отметили дискомфорт в подходе {fmt(stop.kg)} кг × {stop.reps}. До конца тренировки это упражнение
                закрыто.
              </p>
            </div>
            <div className="row wrap">
              <Swap station={s} diary={d} kg={stop.kg} select={swap} label="Подобрать замену" />
              <GlassButton onClick={() => go('gym')}>Выбрать в зале</GlassButton>
            </div>
          </section>
        ) : (
          next && (
            <SetEntry
              key={session.id + '_' + id}
              diary={d}
              session={session}
              station={s}
              sets={sets}
              next={next}
              swap={swap}
              onSaved={() =>
                requestAnimationFrame(() => {
                  const panel = recommendationPanel.current
                  if (panel?.hasAttribute('tabindex')) panel.focus({ preventScroll: true })
                  panel?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
                })
              }
            />
          )
        )}
      </section>
      {upcoming ? (
        <section ref={recommendationPanel} className="advice row between" aria-live="polite">
          <div>
            <p>После отдыха</p>
            <h3>{upcoming.name}</h3>
          </div>
          <button className="text-btn" onClick={() => useNav.setState({ stay: true })}>
            Остаться
          </button>
        </section>
      ) : (
        !!sets.length &&
        next && (
          <section ref={recommendationPanel} className="advice row" aria-live="polite">
            <Sparkles size={21} />
            <div>
              <h3 className="target-line">
                <span>
                  {type === 'bodyweight_assisted' ? 'Противовес' : 'Далее'}{' '}
                  <b>
                    {fmt(next.kg)} кг × {next.reps}
                  </b>
                </span>
                <span>
                  В следующий раз{' '}
                  <b>
                    {fmt(next.nextKg)} кг × {next.nextReps}
                  </b>
                </span>
              </h3>
              <p>{next.reason}</p>
            </div>
          </section>
        )
      )}
      {!!session.sets.length && (
        <section className="panel history">
          <h2>Выполненные подходы</h2>
          {[...session.sets].reverse().map((set, i) => (
            <div className="history-line" key={set.id}>
              <span className="tiny-check">
                <Check size={14} />
              </span>
              <div className="set-info">
                <span>{all.find((x) => x.id === set.stationId)?.name}</span>
                <small style={{ color: colors[set.effort] }}>
                  {set.warmup ? 'Разминка · ' : ''}
                  Усилие · {effortNames[set.effort]}
                </small>
              </div>
              <b>
                {fmt(set.kg)} кг × {set.reps}
              </b>
              <div className="row set-actions">
                <EditSet diary={d} session={session} set={set} />
                <button
                  className="icon"
                  aria-label={'Удалить подход ' + (session.sets.length - i)}
                  onClick={() => remove(set)}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
