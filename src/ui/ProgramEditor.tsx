import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, ChevronDown, GripVertical, Plus, Trash2 } from 'lucide-react'
import { GlassButton } from '@/components/liquid-glass'
import { toast } from '@/components/liquid-glass/glass-toast'
import { type Diary, type Goal, type Program } from '@/model'
import { goalFor, repRange } from '@/programs'
import { stations } from '@/state'
import { change, Confirm, duration } from './common'
import { Picker } from './Dropdown'
import { useNav, type ProgramDraft } from './navigation'
import { useExerciseOrder } from './useExerciseOrder'

const counts = Array.from({ length: 20 }, (_, i) => i + 1)
const reps = Array.from({ length: 100 }, (_, i) => i + 1)
const rests = Array.from({ length: 39 }, (_, i) => 30 + i * 15)
type Item = Program['exercises'][number]

function GoalFields({ item, update }: { item: Item; update: (patch: Partial<Goal>) => void }) {
  const seconds = rests.includes(item.rest) ? rests : [...rests, item.rest].sort((a, b) => a - b)
  return (
    <div className="goal-fields">
      <div className="field">
        Подходы
        <Picker label="Подходы" value={String(item.sets)} numbers={counts} onChange={(v) => update({ sets: +v })} />
      </div>
      <div className="field">
        Повторы от
        <Picker
          label="Повторы от"
          value={String(item.minReps)}
          numbers={reps}
          onChange={(v) => update({ minReps: +v, maxReps: Math.max(item.maxReps, +v) })}
        />
      </div>
      <div className="field">
        Повторы до
        <Picker
          label="Повторы до"
          value={String(item.maxReps)}
          numbers={reps}
          onChange={(v) => update({ maxReps: +v, minReps: Math.min(item.minReps, +v) })}
        />
      </div>
      <div className="field">
        Отдых
        <Picker
          label="Отдых"
          value={String(item.rest)}
          numbers={seconds}
          unit="с"
          align="end"
          onChange={(v) => update({ rest: +v })}
        >
          <span>{item.rest} с</span>
          <ChevronDown size={16} aria-hidden />
        </Picker>
      </div>
    </div>
  )
}

export default function ProgramEditor({ diary, draft }: { diary: Diary; draft: ProgramDraft }) {
  const { value, original } = draft
  const { name, exercises } = value
  const all = stations(diary)
  const byId = new Map(all.map((s) => [s.id, s]))
  const used = new Set(exercises.map((x) => x.stationId))
  const choices = all.filter((s) => !used.has(s.id) && !diary.hidden.includes(s.id))
  const [expanded, expand] = useState('')
  const [message, announce] = useState('')
  const title = useRef<HTMLHeadingElement>(null)
  const saveTouch = useRef<{ id: number; x: number; y: number } | null>(null)
  const trimmed = name.trim()
  const total = exercises.reduce((count, x) => count + x.sets, 0)
  const current = diary.programs?.find((p) => p.id === value.id)
  const stale = JSON.stringify(current) !== JSON.stringify(original)
  const dirty = original ? JSON.stringify(value) !== JSON.stringify(original) : !!(name || exercises.length)
  const issue = stale
    ? 'Программа изменилась на другом устройстве. Откройте её заново.'
    : total > 1000
      ? 'В тренировке может быть до 1000 подходов.'
      : (name || exercises.length) && !trimmed
        ? 'Введите название программы.'
        : exercises.some((x) => !byId.has(x.stationId))
          ? 'Уберите недоступные упражнения.'
          : ''
  useLayoutEffect(() => {
    title.current?.focus({ preventScroll: true })
    document.getElementById('mini-app')?.scrollIntoView({ block: 'start', behavior: 'instant' })
  }, [])
  function update(patch: Partial<Program>) {
    useNav.setState({ programDraft: { original, value: { ...value, ...patch } } })
  }
  function reveal(id: string) {
    requestAnimationFrame(() => {
      document.getElementById('edit-' + id)?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    })
  }
  function add(stationId: string) {
    const s = byId.get(stationId)
    if (!s || used.has(stationId)) return
    update({ exercises: [...exercises, { stationId, ...goalFor(undefined, s) }] })
    expand(stationId)
    reveal(stationId)
  }
  function move(from: number, to: number, scroll = true) {
    if (to === from || to < 0 || to >= exercises.length) return
    const items = exercises.slice()
    const [item] = items.splice(from, 1)
    items.splice(to, 0, item)
    update({ exercises: items })
    announce(byId.get(item.stationId)?.name + ' · ' + (to + 1) + ' из ' + items.length)
    if (scroll) reveal(item.stationId)
  }
  // Pointer sorting already scrolls at the edges. A delayed reveal after
  // dropping a row can move the save button under the next touch.
  const drag = useExerciseOrder((from, to) => move(from, to, false))
  function cancelSaveTouch() {
    saveTouch.current = null
  }
  function close(selected = original?.id ?? '') {
    useNav.setState({ programDraft: undefined, library: selected })
    document.getElementById('mini-app')?.scrollIntoView({ block: 'start', behavior: 'instant' })
  }
  function save() {
    if (issue || !trimmed || !exercises.length) return
    change({ type: 'saveProgram', program: { ...value, name: trimmed } }, () => {
      close(value.id)
      toast.success('Программа сохранена')
    })
  }
  const back = (
    <button className="row text-btn program-back" onClick={dirty ? undefined : () => close()}>
      <ArrowLeft size={17} />
      Мои программы
    </button>
  )
  return (
    <section className="program-library stack">
      <div>
        {dirty ? (
          <Confirm
            title="Отменить изменения?"
            message="Изменения в программе не сохранятся."
            verb="Выйти"
            run={() => close()}
          >
            {back}
          </Confirm>
        ) : (
          back
        )}
        <h1 ref={title} tabIndex={-1}>
          {original ? 'Изменить программу' : 'Новая программа'}
        </h1>
      </div>
      <label className="field program-title">
        Название программы
        <input
          required
          maxLength={100}
          placeholder="Например, Грудь и трицепс"
          value={name}
          aria-invalid={!!name && !trimmed}
          onChange={(event) => update({ name: event.target.value })}
        />
      </label>
      <section className="panel program-builder">
        <div className="row between">
          <h2>Упражнения</h2>
          {!!exercises.length && (
            <span className="muted">
              {exercises.length} упр. · {total} подх.
            </span>
          )}
        </div>
        <p aria-live="polite" className="sr-only">
          {message}
        </p>
        {exercises.length > 0 ? (
          <>
            {exercises.length > 1 && (
              <p className="muted program-tip">Тяните за ручку слева, чтобы изменить порядок.</p>
            )}
            <ol aria-label="Порядок упражнений" className="program-order">
              {exercises.map((item, i) => {
                const station = byId.get(item.stationId)
                const label = station?.name ?? 'Недоступное упражнение'
                const open = expanded === item.stationId
                return (
                  <li key={item.stationId} id={'edit-' + item.stationId}>
                    <div className="program-row">
                      {exercises.length > 1 && (
                        <button
                          aria-label={'Переместить ' + label}
                          className="program-grip"
                          type="button"
                          aria-keyshortcuts="ArrowUp ArrowDown"
                          onPointerDown={(e) => drag(e, i)}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                              e.preventDefault()
                              move(i, i + (e.key === 'ArrowUp' ? -1 : 1))
                            }
                          }}
                          onClick={(e) => {
                            if (!e.detail) expand(open ? '' : item.stationId)
                          }}
                        >
                          <GripVertical size={21} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="row program-entry"
                        aria-expanded={open}
                        onClick={() => {
                          expand(open ? '' : item.stationId)
                          if (!open) reveal(item.stationId)
                        }}
                      >
                        <span className="program-index">{i + 1}</span>
                        <span>
                          {label}
                          <small>
                            {item.sets} × {repRange(item)} · Отдых {duration(item.rest)}
                          </small>
                          {diary.hidden.includes(item.stationId) && <small className="warning">Скрыт в зале</small>}
                        </span>
                        <ChevronDown size={17} aria-hidden />
                      </button>
                    </div>
                    {open && (
                      <div className="goal-editor">
                        <GoalFields
                          item={item}
                          update={(patch) =>
                            update({ exercises: exercises.map((x, k) => (k === i ? { ...x, ...patch } : x)) })
                          }
                        />
                        <div className="row program-edit-actions">
                          {exercises.length > 1 && (
                            <>
                              <button disabled={!i} className="row text-btn" onClick={() => move(i, i - 1)}>
                                <ArrowUp size={15} />
                                Выше
                              </button>
                              <button
                                disabled={i === exercises.length - 1}
                                className="row text-btn"
                                onClick={() => move(i, i + 1)}
                              >
                                <ArrowDown size={15} />
                                Ниже
                              </button>
                            </>
                          )}
                          <button
                            className="row text-btn danger"
                            aria-label={'Убрать ' + label}
                            onClick={() => {
                              update({ exercises: exercises.filter((x) => x !== item) })
                              expand('')
                            }}
                          >
                            <Trash2 size={15} />
                            Убрать
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}
            </ol>
          </>
        ) : (
          <p className="muted program-help">Добавьте первое упражнение и настройте подходы, повторы и отдых.</p>
        )}
        {choices.length && exercises.length < 120 ? (
          <Picker
            label="Добавить упражнение"
            search="Найти упражнение"
            value=""
            className="row program-add menu-trigger"
            options={choices.map((s) => ({ value: s.id, label: s.name, keywords: s.aliases }))}
            onChange={add}
          >
            <Plus size={18} />
            Добавить упражнение
            <ChevronDown size={16} className="menu-arrow" aria-hidden />
          </Picker>
        ) : (
          <p className="muted program-help">
            {exercises.length ? 'Больше упражнений добавить нельзя.' : 'Верните тренажёры в разделе «Настроить зал».'}
          </p>
        )}
      </section>
      {issue && (
        <p role="alert" className="warning">
          {issue}
        </p>
      )}
      <GlassButton
        size="lg"
        material="tinted"
        className="bg-[#b19aff] text-[#170e2c]"
        disabled={!!issue || !trimmed || !exercises.length}
        onTouchStart={(event) => {
          const finger = event.touches[0]
          saveTouch.current =
            event.touches.length === 1 ? { id: finger.identifier, x: finger.clientX, y: finger.clientY } : null
        }}
        onTouchMove={(event) => {
          const start = saveTouch.current
          const finger = event.touches[0]
          if (
            start &&
            (event.touches.length !== 1 || Math.hypot(finger.clientX - start.x, finger.clientY - start.y) > 8)
          )
            cancelSaveTouch()
        }}
        onTouchCancel={cancelSaveTouch}
        onPointerCancel={cancelSaveTouch}
        onTouchEnd={(event) => {
          // Some WebViews omit the compatibility click just after a drag.
          // Activate once on a completed tap; leave mouse and keyboard alone.
          const start = saveTouch.current
          cancelSaveTouch()
          if (!start || !event.cancelable || event.touches.length) return
          const finger = event.changedTouches[0]
          if (finger.identifier !== start.id || Math.hypot(finger.clientX - start.x, finger.clientY - start.y) > 8)
            return
          const target = document.elementFromPoint(finger.clientX, finger.clientY)
          if (!event.currentTarget.contains(target)) return
          event.preventDefault()
          event.currentTarget.click()
        }}
        onClick={save}
      >
        Сохранить программу
      </GlassButton>
    </section>
  )
}
