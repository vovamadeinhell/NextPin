import { useLayoutEffect, useRef } from 'react'
import { ArrowLeft, ChevronDown, ListChecks, Pencil, Play, Plus, Repeat2, Trash2 } from 'lucide-react'
import { GlassButton } from '@/components/liquid-glass'
import { toast } from '@/components/liquid-glass/glass-toast'
import { uid } from '@/client'
import type { Diary, Program } from '@/model'
import { lastWorkout, repRange, repeatProgram } from '@/programs'
import { active, stations } from '@/state'
import { Confirm, change, duration } from './common'
import { go, openPrograms, useNav } from './navigation'
import Editor from './ProgramEditor'
import { Coach, StartAdvice } from './Coach'
import './programs.css'

const primary = 'bg-[#b19aff] text-[#170e2c]'

export function ProgramShortcut({ diary, compact = false }: { diary: Diary; compact?: boolean }) {
  const count = diary.programs?.length ?? 0
  return (
    <GlassButton
      size={compact ? 'md' : 'lg'}
      className={
        compact
          ? '!px-3 !text-[13px] bg-[#292636] text-[#ded3ff]'
          : 'min-w-0 flex-1 !px-2 !text-[clamp(12px,3.75cqw,14px)]'
      }
      material={compact ? 'tinted' : 'clear'}
      icon={compact ? <ListChecks /> : undefined}
      iconPosition="start"
      aria-label="Мои программы"
      onClick={() => openPrograms()}
    >
      {compact && count ? 'Мои программы · ' + count : 'Мои программы'}
    </GlassButton>
  )
}

export function RepeatLast({ diary }: { diary: Diary }) {
  const last = lastWorkout(diary)
  if (!last || active(diary)) return null
  const missing = last.stationIds.filter((s) => diary.hidden.includes(s))
  if (missing.length) {
    const names = stations(diary)
      .filter((s) => missing.includes(s.id))
      .map((s) => s.name)
    return (
      <p className="muted program-help">
        Чтобы повторить тренировку, верните в зал скрытые тренажёры ({names.join(', ')}).
      </p>
    )
  }
  return (
    <GlassButton
      className="w-full !px-2 !text-[clamp(12px,3.85cqw,14px)]"
      icon={<Repeat2 />}
      iconPosition="start"
      onClick={() =>
        change({ type: 'repeatLast', sessionId: uid(), at: Date.now() }, () => go('workout', last.stationIds[0]))
      }
    >
      Повторить прошлую тренировку
    </GlassButton>
  )
}

function ProgramPreview({ diary, program, edit }: { diary: Diary; program: Program; edit: () => void }) {
  const equipment = stations(diary)
  const current = active(diary)
  const hidden = program.exercises.some((x) => diary.hidden.includes(x.stationId))
  return (
    <div className="program-preview">
      <ol>
        {program.exercises.map((item, i) => (
          <li key={item.stationId}>
            <span className="program-index">{i + 1}</span>
            <span>
              {equipment.find((s) => s.id === item.stationId)?.name}
              {diary.hidden.includes(item.stationId) && <small className="warning">Скрыт в зале</small>}
            </span>
            <span className="program-target">
              {item.sets} × {repRange(item)}
              <small>Отдых {duration(item.rest)}</small>
            </span>
          </li>
        ))}
      </ol>
      {hidden && <p className="warning">Верните скрытые тренажёры в зал или уберите их из программы.</p>}
      {!current && !hidden && <StartAdvice diary={diary} program={program} />}
      {!current && (
        <GlassButton
          disabled={hidden}
          className={primary + ' w-full'}
          material="tinted"
          icon={<Play />}
          iconPosition="start"
          onClick={() =>
            change({ type: 'startProgram', programId: program.id, sessionId: uid(), at: Date.now() }, () =>
              go('workout', program.exercises[0].stationId),
            )
          }
        >
          Начать тренировку
        </GlassButton>
      )}
      <div className="row between">
        <button type="button" className="text-btn row" onClick={edit}>
          <Pencil size={16} />
          Изменить
        </button>
        <Confirm
          title="Удалить программу?"
          message={'«' + program.name + '» исчезнет из списка. Все тренировки останутся в дневнике.'}
          verb="Удалить"
          run={() =>
            change({ type: 'deleteProgram', programId: program.id }, () => {
              useNav.setState({ library: '' })
              toast('Программа удалена')
            })
          }
        >
          <button className="text-btn danger row">
            <Trash2 size={16} />
            Удалить
          </button>
        </Confirm>
      </div>
    </div>
  )
}

export function ProgramLibrary({ diary, selected }: { diary: Diary; selected: string }) {
  const draft = useNav((n) => n.programDraft)
  const heading = useRef<HTMLHeadingElement>(null)
  const programs = diary.programs ?? []
  const last = lastWorkout(diary)
  const busy = !!active(diary)
  const editing = !!draft
  useLayoutEffect(() => {
    if (editing) return
    heading.current?.focus({ preventScroll: true })
    const chosen = document.getElementById('personal-' + useNav.getState().library)
    if (chosen) chosen.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  }, [editing])
  function edit(original?: Program, copy?: Program) {
    const value = original ?? { name: copy?.name ?? '', exercises: copy?.exercises ?? [], id: uid() }
    useNav.setState({ programDraft: { value, original } })
  }
  if (draft) return <Editor diary={diary} draft={draft} />
  const full = programs.length >= 100
  return (
    <section className="program-library stack">
      <div>
        <button className="row text-btn program-back" onClick={() => go('gym')}>
          <ArrowLeft size={17} />
          Мой зал
        </button>
        <h1 tabIndex={-1} ref={heading}>
          Мои программы
        </h1>
      </div>
      <Coach diary={diary} />
      {busy && (
        <p className="program-help muted">
          Сейчас идёт тренировка. Можно редактировать программы и запустить любую после завершения.
        </p>
      )}
      {programs.length > 0 ? (
        <div className="panel program-plans">
          {programs.map((p) => {
            const expanded = selected === p.id
            const total = p.exercises.reduce((count, x) => count + x.sets, 0)
            return (
              <div className="program-item" key={p.id}>
                <button
                  type="button"
                  className="row between program-name"
                  id={'personal-' + p.id}
                  aria-expanded={expanded}
                  onClick={() => useNav.setState({ library: expanded ? '' : p.id })}
                >
                  <span>
                    {p.name}
                    <small>
                      {p.exercises.length} упр. · {total} подх.
                    </small>
                  </span>
                  <ChevronDown size={20} aria-hidden />
                </button>
                {expanded && <ProgramPreview diary={diary} program={p} edit={() => edit(p)} />}
              </div>
            )
          })}
        </div>
      ) : (
        <p className="program-help muted">
          Соберите тренировку один раз. Сохраните порядок упражнений, подходы, повторы и отдых для следующего похода в
          зал.
        </p>
      )}
      {full ? (
        <p className="muted">Сохранено 100 программ. Удалите ненужную, чтобы добавить новую.</p>
      ) : (
        <div className="program-actions">
          <GlassButton
            material="tinted"
            size="lg"
            className={primary}
            icon={<Plus />}
            iconPosition="start"
            onClick={() => edit()}
          >
            Создать программу
          </GlassButton>
          {last && (
            <GlassButton onClick={() => edit(undefined, repeatProgram(last, stations(diary)))}>
              Из прошлой тренировки
            </GlassButton>
          )}
        </div>
      )}
    </section>
  )
}
