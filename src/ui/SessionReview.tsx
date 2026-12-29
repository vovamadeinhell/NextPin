import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, ChartNoAxesColumn, ChevronDown, Send, Sparkles } from 'lucide-react'
import { GlassButton } from '@/components/liquid-glass'
import {
  answerSource,
  assistantMode,
  assistantName,
  canAnalyze,
  disclosure,
  hasFallback,
  requestReview,
  useReviews,
  type Focus,
} from '@/assistant'
import { useJournal, useRemaining } from '@/client'
import { compareWorkouts, reviewExercises, workingTotals } from '@/domain/review'
import type { Diary, Session, Station } from '@/model'
import { stations } from '@/state'
import { change, Confirm, date, duration, fmt } from './common'
import { go } from './navigation'
import './review.css'

type Props = { diary: Diary; session: Session; featured?: boolean }
type Exercise = ReturnType<typeof reviewExercises>[number]

function setLabel(station: Station, set: { kg: number; reps: number }) {
  const prefix =
    station.equipmentType === 'bodyweight_assisted' ? '−' : station.equipmentType === 'bodyweight_plus' ? '+' : ''
  return prefix + fmt(set.kg) + ' кг × ' + set.reps
}

function ExerciseReview({ item }: { item: Exercise }) {
  const { station, previous, last, next, reason } = item
  const note =
    station.equipmentType === 'bodyweight_assisted'
      ? 'Противовес'
      : station.equipmentType === 'bodyweight_plus'
        ? 'Отягощение'
        : station.equipmentType === 'dumbbell' && station.paired !== false
          ? 'Одна гантель'
          : ''
  return (
    <li>
      <button
        className="review-station row between"
        onClick={() => go('diary', station.id)}
        aria-label={'График силы · ' + station.name}
      >
        {station.name}
        <ChartNoAxesColumn size={16} />
      </button>
      <div className="review-comparison">
        <div>
          <small>{previous ? date(previous.startedAt) : 'Раньше'}</small>
          {previous ? setLabel(station, previous) : <span className="muted">Нет данных</span>}
        </div>
        <ArrowRight size={15} aria-hidden />
        <div>
          <small>В этот раз</small>
          <strong>{setLabel(station, last)}</strong>
        </div>
      </div>
      {note && (
        <small>
          {note} · Нагрузка {previous && fmt(previous.loadKg) + ' → '}
          {fmt(last.loadKg)} кг
        </small>
      )}
      {next && (
        <p className="review-target">
          В следующий раз <b>{setLabel(station, next)}</b>
        </p>
      )}
      <small className={next ? '' : 'warning'}>{reason}</small>
    </li>
  )
}

const focuses = [
  ['summary', 'Итог'],
  ['progress', 'Где прогресс?'],
  ['next', 'Что дальше?'],
] as const

function useRetryCountdown(retryAt = 0) {
  const [seconds, setSeconds] = useState(0)
  useLayoutEffect(() => {
    const left = () => Math.max(0, Math.ceil((retryAt - Date.now()) / 1000))
    const initial = left()
    setSeconds(initial)
    if (!initial) return
    const timer = window.setInterval(() => {
      const value = left()
      setSeconds(value)
      if (!value) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [retryAt])
  return seconds
}

function LocalResult({ diary, session }: Props) {
  const equipment = new Map(stations(diary).map((station) => [station.id, station]))
  const { sets, tonnage, reps } = workingTotals(session.sets, equipment)
  const pain = session.sets.find((s) => s.effort === 'pain')
  return (
    <div>
      <strong>По записям NextPin</strong>
      <p>
        {sets
          ? `Рабочих подходов — ${sets}, повторов — ${reps}. Объём — ${fmt(tonnage)} кг.`
          : 'Записана только разминка.'}
      </p>
      {pain && <p className="warning">{equipment.get(pain.stationId)?.name} · Дискомфорт. Выберите замену.</p>}
      <small>Повторный запрос в облако расходует ещё одну попытку.</small>
    </div>
  )
}

function Analysis({ diary, session }: Props) {
  const panel = useRef<HTMLElement>(null)
  const status = useJournal((s) => s.status)
  const review = useReviews((s) => s[session.id])
  const retrySeconds = useRetryCountdown(review?.retryAt)
  const remaining = useRemaining()
  const { local, automatic, exhausted, problem, notice } = assistantMode(remaining, diary.aiModel)
  const start = local
    ? 'Разобрать с Qwen'
    : diary.aiModel === 'gigachat'
      ? 'Разобрать с ' + assistantName
      : 'Разобрать тренировку'
  const title = hasFallback || local ? 'Разбор' : assistantName
  const allowance = remaining === null ? '1 запрос' : 'Осталось сегодня · ' + remaining
  const [writing, compose] = useState(false)
  const [freeQuestion, setFreeQuestion] = useState(false)
  const [text, setText] = useState('')
  const localAtConsent = useRef(false)
  const ask = (focus: Focus, text?: string, localOnly = local) => {
    compose(false)
    const factsOnly = !!text && (freeQuestion || exhausted)
    requestReview({
      sessionId: session.id,
      focus,
      text,
      ...(factsOnly ? { factsOnly: true } : localOnly ? { localOnly: true } : {}),
    })
  }
  const busy = review?.phase === 'waiting' || review?.phase === 'loading'
  const wasBusy = useRef(false)
  useLayoutEffect(() => {
    const box = panel.current
    const bounds = box?.getBoundingClientRect()
    const bottom = box?.closest('.app-scroll')?.getBoundingClientRect().bottom
    // Reveal the answer only while the user is still looking at the request.
    if (
      wasBusy.current &&
      !busy &&
      box &&
      bounds &&
      bottom &&
      bounds.top >= 0 &&
      bounds.top < bottom &&
      bounds.bottom > bottom
    ) {
      box.scrollIntoView({ block: bounds.height > bottom ? 'start' : 'nearest', behavior: 'instant' })
    }
    wasBusy.current = busy
  }, [busy])
  const disabled = status !== 'ready' || busy
  const selected = review?.selected
  const canSubmit = !disabled && !!text.trim() && (!retrySeconds || text.trim() !== review?.retryText)
  const canAskFacts = exhausted && diary.aiConsent
  const showPrompts =
    canAskFacts ||
    (review &&
      (Object.keys(review.answers).length > 0 ||
        review.phase === 'stale' ||
        (!exhausted && (review.phase === 'done' || review.retryAt !== undefined))))
  const answer = selected && (selected.text ? review.custom : review.answers[selected.focus])
  const sources = answer?.sourceSessionIds
    .map((id) => diary.sessions.find((s) => s.id === id))
    .flatMap((s) => (s ? [date(s.startedAt)] : []))
  return (
    <section
      className="analysis stack"
      ref={panel}
      aria-label={hasFallback ? 'Разбор тренировки' : 'Разбор · ' + title}
    >
      <h3 className="row">
        <Sparkles size={18} />
        {title}
        {!exhausted && !local && (remaining !== null || !review) && (
          <small>
            {hasFallback && assistantName + ' · '}
            {allowance}
          </small>
        )}
      </h3>
      {!review && !exhausted && !(writing && freeQuestion) && (
        <>
          <p>{notice ?? 'Где есть прогресс и что попробовать дальше?'}</p>
          {diary.aiConsent ? (
            <GlassButton
              material="tinted"
              className="bg-[#413560] text-white"
              disabled={disabled}
              onClick={() => ask('summary')}
            >
              {start}
            </GlassButton>
          ) : (
            <Confirm
              title="Разрешить анализ дневника?"
              message={disclosure(diary.aiModel) + ' Автоматических запросов нет.'}
              verb="Разрешить и разобрать"
              disabled={disabled}
              run={() =>
                change({ type: 'consent', value: true }, () => ask('summary', undefined, localAtConsent.current))
              }
            >
              <button
                className="review-start"
                onClickCapture={() => {
                  localAtConsent.current = local
                }}
              >
                {start}
              </button>
            </Confirm>
          )}
        </>
      )}
      <div className="review-response" role="status" aria-live="polite">
        {selected?.text && <p className="muted">{selected.text}</p>}
        {review?.phase === 'waiting' && <p>Жду сохранения дневника…</p>}
        {review?.phase === 'loading' && (
          <p>{selected?.factsOnly ? 'Проверяю записи дневника…' : 'Сравниваю подходы и рабочие веса…'}</p>
        )}
        {review?.phase === 'stale' && <p>Данные тренировки изменились. Запросите разбор ещё раз.</p>}
        {review?.error && review.error !== problem && <p className="warning">{review.error}</p>}
        {review?.phase === 'error' && review.rejected && !selected?.text && (
          <LocalResult diary={diary} session={session} />
        )}
        {review?.phase === 'done' && answer && (
          <>
            <p>{answer.answer}</p>
            <small>
              Ответ от {answerSource(answer)} · По записям за {sources?.join(', ')}
            </small>
          </>
        )}
        {problem && !busy && <p className="muted">{problem}</p>}
        {(canAskFacts || (writing && freeQuestion)) && !busy && (
          <small>NextPin ответит о весах, повторах и тоннаже этой тренировки без ИИ и расхода лимита.</small>
        )}
        {review && review.phase !== 'error' && retrySeconds > 0 && <small>Повтор запроса через {retrySeconds} с</small>}
        {status === 'offline' && <small>Разбор будет доступен, когда появится связь.</small>}
      </div>
      {review?.phase === 'error' && (!exhausted || review.selected.factsOnly) && (
        <button
          className="text-btn"
          disabled={disabled || retrySeconds > 0}
          onClick={() => requestReview(review.selected)}
        >
          Повторить запрос{retrySeconds > 0 && ` через ${retrySeconds} с`}
        </button>
      )}
      {(showPrompts || (writing && freeQuestion && diary.aiConsent)) && (
        <>
          <div className="review-prompts" role="group" aria-label="Уточнить разбор">
            {focuses
              .filter(([focus]) => !!review && (!exhausted || review.answers[focus]))
              .map(([focus, label]) => (
                <button
                  key={focus}
                  disabled={disabled || (retrySeconds > 0 && !review?.answers[focus])}
                  aria-pressed={!selected?.text && selected?.focus === focus && !writing}
                  onClick={() => ask(focus)}
                >
                  {label}
                </button>
              ))}
            {diary.aiConsent && (
              <button
                disabled={disabled}
                aria-expanded={writing}
                onClick={() => {
                  setFreeQuestion(!writing && exhausted)
                  compose(!writing)
                }}
              >
                Свой вопрос
              </button>
            )}
          </div>
          {writing && diary.aiConsent && (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault()
                if (canSubmit) ask(selected?.focus ?? 'summary', text)
              }}
            >
              <label className="field">
                Вопрос по этой тренировке
                <textarea
                  required
                  maxLength={1500}
                  rows={2}
                  placeholder={
                    exhausted || freeQuestion ? 'Сколько подходов и какой объём?' : 'Почему в конце стало тяжелее?'
                  }
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              </label>
              <GlassButton type="submit" disabled={!canSubmit} icon={<Send />}>
                Спросить
              </GlassButton>
            </form>
          )}
        </>
      )}
      {review && !exhausted && (
        <small>
          {notice ??
            (automatic
              ? 'Если облако недоступно, ответит Qwen на сервере бота.'
              : 'Запросы в облако расходуют лимит.')}{' '}
          ИИ может ошибаться. Подходы и объём этой тренировки NextPin считает без запросов к ИИ.
        </small>
      )}
    </section>
  )
}

function ExerciseList({ diary, session }: Props) {
  const [all, showAll] = useState(false)
  const items = useMemo(() => reviewExercises(diary, session), [diary, session])
  const stopped = new Set(session.sets.filter((s) => s.warmup && s.effort === 'pain').map((s) => s.stationId))
  for (const { station } of items) stopped.delete(station.id)
  if (!items.length && !stopped.size) return null
  return (
    <section className="exercise-review">
      <h2>{items.length ? 'Рабочие веса' : 'Разминка'}</h2>
      {stopped.size > 0 &&
        stations(diary)
          .filter((s) => stopped.has(s.id))
          .map((s) => (
            <p key={s.id} className="warning">
              {s.name} · Дискомфорт на разминке. Выберите другое упражнение.
            </p>
          ))}
      {items.length > 0 && <p className="muted">Сравнение последних рабочих подходов по каждому упражнению</p>}
      <ul>
        {(all ? items : items.slice(0, 3)).map((item) => (
          <ExerciseReview key={item.station.id} item={item} />
        ))}
      </ul>
      {items.length > 3 && (
        <button className="text-btn row" aria-expanded={all} onClick={() => showAll(!all)}>
          {all ? 'Свернуть' : 'Все упражнения · ' + items.length} <ChevronDown size={16} />
        </button>
      )}
    </section>
  )
}

function SessionComparison({ diary, session }: Props) {
  const result = useMemo(() => compareWorkouts(diary, session), [diary, session])
  if (!result) return null
  const { previous, current, at, name } = result
  return (
    <section className="session-comparison">
      <h3>Сравнение тренировок</h3>
      <p className="muted">
        Прошлая · {date(at)} · {name}
      </p>
      <table>
        <thead>
          <tr>
            <td />
            <th scope="col">Прошлая</th>
            <th scope="col">Эта</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Тоннаж, кг</th>
            <td>{fmt(previous.tonnage)}</td>
            <td>{fmt(current.tonnage)}</td>
          </tr>
          <tr>
            <th scope="row">Рабочие подходы</th>
            <td>{previous.sets}</td>
            <td>{current.sets}</td>
          </tr>
          <tr>
            <th scope="row">Время</th>
            <td>{duration(previous.seconds)}</td>
            <td>{duration(current.seconds)}</td>
          </tr>
        </tbody>
      </table>
    </section>
  )
}

export function SessionReview({ diary, session, featured }: Props) {
  if (!session.endedAt || !session.sets.length) return null
  return (
    <>
      {canAnalyze && <Analysis diary={diary} session={session} />}
      <SessionComparison diary={diary} session={session} />
      {featured && <ExerciseList diary={diary} session={session} />}
    </>
  )
}
