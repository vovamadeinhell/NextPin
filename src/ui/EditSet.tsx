import { useState } from 'react'
import { Pencil } from 'lucide-react'
import { Popover, PopoverClose, PopoverTitle, PopoverTrigger } from '@ui-sdk/react/popover'
import { toast } from '@/components/liquid-glass/glass-toast'
import { effortSchema, type Diary, type Session, type Station, type WorkoutSet } from '@/model'
import { effortNames, weights } from '@/domain'
import { stations } from '@/state'
import { forSet } from '@/domain/stack'
import { change } from './common'
import { clearDraft } from './navigation'
import { Dropdown, Picker } from './Dropdown'
import './setup.css'

const reps = Array.from({ length: 100 }, (_, i) => i + 1)
const efforts = effortSchema.options.map((value) => ({ value, label: effortNames[value] }))
const kinds = [
  { value: 'work', label: 'Рабочий' },
  { value: 'warmup', label: 'Разминка' },
]

export function weightLabel(type: Station['equipmentType']) {
  if (type === 'bodyweight_assisted') return 'Противовес'
  if (type === 'dumbbell') return 'Одна гантель'
  if (type === 'bodyweight_plus') return 'Доп. вес'
  return 'Вес'
}

type Props = { diary: Diary; session: Session; set: WorkoutSet }
export function EditSet(props: Props) {
  const { session, set } = props
  const [open, toggle] = useState(false)
  return (
    <Popover presentation="popover" open={open} onOpenChange={toggle}>
      <PopoverTrigger className="icon edit-set" aria-label={'Изменить подход ' + (session.sets.indexOf(set) + 1)}>
        <Pencil size={16} aria-hidden />
      </PopoverTrigger>
      <Dropdown align="end" className="setup-panel set-editor">
        <PopoverTitle>Изменить подход</PopoverTitle>
        {open && (
          <Editor
            {...props}
            key={[set.id, set.kg, set.reps, set.effort, set.warmup].join('-')}
            close={() => toggle(false)}
          />
        )}
      </Dropdown>
    </Popover>
  )
}
function Editor({ diary, session, set, close }: Props & { close: () => void }) {
  const station = forSet(
    stations(diary).find((s) => s.id === set.stationId)!,
    set,
  )
  const grid = weights(station, set.bodyKg)
  const [draft, update] = useState(set)
  const label = weightLabel(station.equipmentType)
  function save() {
    const { kg, reps, effort, warmup } = draft
    change(
      {
        type: 'editSet',
        sessionId: session.id,
        setId: set.id,
        kg,
        reps,
        effort,
        warmup,
        manualWeight: !grid.includes(kg),
      },
      () => {
        if (!session.endedAt) clearDraft(session.id + '_' + station.id)
        close()
        toast.success('Подход изменён')
      },
    )
  }
  return (
    <>
      <div className="setup-form">
        <strong>{station.name}</strong>
        <div className="setup-field">
          <span>{label}, кг</span>
          <Picker
            label={label}
            align="end"
            numbers={grid}
            manual={{ station, bodyKg: set.bodyKg }}
            unit="кг"
            value={String(draft.kg)}
            onChange={(v) => update({ ...draft, kg: +v })}
          />
        </div>
        <div className="setup-field">
          <span>Повторы</span>
          <Picker
            label="Повторы"
            align="end"
            numbers={reps}
            value={String(draft.reps)}
            onChange={(v) => update({ ...draft, reps: +v })}
          />
        </div>
        <div className="setup-field">
          <span>Подход</span>
          <Picker
            label="Тип подхода"
            align="end"
            options={kinds}
            value={draft.warmup ? 'warmup' : 'work'}
            onChange={(v) => update({ ...draft, warmup: v === 'warmup' })}
          />
        </div>
        <div className="setup-field">
          <span>Усилие</span>
          <Picker
            label="Усилие"
            align="end"
            options={efforts}
            value={draft.effort}
            onChange={(v) => update({ ...draft, effort: effortSchema.parse(v) })}
          />
        </div>
        {draft.effort === 'pain' && !session.endedAt && (
          <span className="warning">После сохранения упражнение закроется до конца тренировки.</span>
        )}
      </div>
      <div className="setup-actions">
        <PopoverClose>Отмена</PopoverClose>
        <button type="button" onClick={save}>
          Сохранить
        </button>
      </div>
    </>
  )
}
