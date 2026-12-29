import { useRef, useState } from 'react'
import { Popover, PopoverTrigger, PopoverTitle, PopoverDescription, PopoverClose } from '@ui-sdk/react/popover'
import { SlidersHorizontal, ArrowLeftRight, Check, ChevronDown } from 'lucide-react'
import { GlassButton } from '@/components/liquid-glass'
import { Dropdown, Picker } from './Dropdown'
import {
  GlassPopover,
  GlassPopoverTrigger,
  GlassPopoverTitle,
  GlassPopoverClose,
} from '@/components/liquid-glass/glass-popover'
import { RangeSlider } from '@/components/liquid-glass/controls/RangeSlider'
import { handles, substitutes, platesPerSide, baseWeight, load, setupFields, singlePin } from '@/domain'
import { bodyKg } from '@/state'
import type { Diary, Setup, Station } from '@/model'
import { change, fmt } from './common'
import './setup.css'

const titles = { seat: 'Сиденье', back: 'Спинка', pad: 'Валик', angle: 'Угол', pulley: 'Ролик', handle: 'Рукоять' }

const setupNames = {
  seat: ['Настроить посадку', 'Настройка посадки'],
  back: ['Настроить посадку', 'Настройка посадки'],
  angle: ['Настроить скамью', 'Угол скамьи'],
  pad: ['Настроить валик', 'Положение валика'],
  pulley: ['Настроить блок', 'Настройка блока'],
  handle: ['Выбрать рукоять', 'Выбор рукояти'],
}

const empty = { value: '', label: '—' }
const positions = Array.from({ length: 20 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))
const adjustable = [empty, ...positions]
const gripOptions = [empty, ...handles.map((h) => ({ value: h, label: h.replace(/^Одиночная /, '') }))]

export function Seat({ station: s, setup }: { station: Station; setup: Setup }) {
  const [draft, set] = useState(setup)
  const fields = setupFields(s)
  if (!fields.length) return null
  const [action, title] = setupNames[fields[0]]
  const cable = fields.includes('pulley')
  const saved = fields
    .filter((k) => setup[k] !== undefined)
    .map((k) => (k === 'handle' ? setup[k] : titles[k] + ' ' + setup[k]))
    .join(' · ')
  return (
    <div className="setup">
      <GlassPopover
        presentation="popover"
        onOpenChange={(open) => {
          if (open) set(setup)
        }}
      >
        <GlassPopoverTrigger aria-label={saved ? action + '. ' + saved : action} className="menu-trigger max-w-full">
          <SlidersHorizontal />
          <span className="truncate">{saved || action}</span>
          <ChevronDown className="menu-arrow" aria-hidden />
        </GlassPopoverTrigger>
        <Dropdown className="setup-panel">
          <GlassPopoverTitle className="!px-0">{title}</GlassPopoverTitle>
          <div className="setup-form">
            {cable && (
              <RangeSlider
                theme="dark"
                min={1}
                max={20}
                step={1}
                label="Высота ролика"
                showValue={false}
                value={draft.pulley ?? 10}
                color="#a890ff"
                onChange={(pulley) => set((v) => ({ ...v, pulley }))}
                startIcon="none"
                endIcon="none"
              />
            )}
            {fields.map((key) => (
              <div className="setup-field" key={key}>
                <span>{titles[key]}</span>
                <Picker
                  label={titles[key]}
                  align="end"
                  value={String(draft[key] ?? (key === 'pulley' ? 10 : ''))}
                  options={key === 'handle' ? gripOptions : key === 'pulley' ? positions : adjustable}
                  onChange={(value) =>
                    set((prev) => ({
                      ...prev,
                      [key]: key === 'handle' ? value || undefined : Number(value) || undefined,
                    }))
                  }
                />
              </div>
            ))}
          </div>
          <div className="setup-actions">
            <GlassPopoverClose>Отмена</GlassPopoverClose>
            <GlassPopoverClose
              variant="solid"
              onClick={() =>
                change({ type: 'setup', stationId: s.id, setup: cable ? { pulley: 10, ...draft } : draft })
              }
            >
              Сохранить
            </GlassPopoverClose>
          </div>
        </Dropdown>
      </GlassPopover>
    </div>
  )
}

export function Plates({ station, kg }: { station: Station; kg: number }) {
  const plates = platesPerSide(station, kg)
  return (
    <div className="plates row wrap">
      <span>
        База {fmt(baseWeight(station))} кг
        {plates.length > 0 ? (singlePin(station) ? ' · На один штырь' : ' · На сторону') : ''}
      </span>
      {[...new Set(plates)].map((p) => {
        const count = plates.filter((x) => x === p).length
        return (
          <span key={p} className="disc" data-kg={p}>
            {count > 1 ? count + ' × ' : ''}
            {fmt(p)}
          </span>
        )
      })}
    </div>
  )
}

export function Swap({
  diary,
  station,
  kg,
  select,
  label = 'Тренажёр занят',
}: {
  label?: string
  diary: Diary
  station: Station
  kg: number
  select: (to: Station, kg: number) => void
}) {
  const [selected, pick] = useState('')
  const [options, list] = useState<ReturnType<typeof substitutes>>([])
  const confirmed = useRef<(typeof options)[number] | undefined>(undefined)
  const choice = options.find((o) => o.station.id === selected) ?? options[0]
  return (
    <Popover
      presentation="popover"
      onOpenChange={(open) => {
        if (open) {
          pick('')
          confirmed.current = undefined
          list(substitutes(diary, station, kg, bodyKg(diary)))
        }
      }}
      onOpenChangeComplete={(open) => {
        if (!open && confirmed.current) {
          const target = confirmed.current
          confirmed.current = undefined
          select(target.station, target.kg)
        }
      }}
    >
      <PopoverTrigger
        render={
          <GlassButton
            icon={<ArrowLeftRight />}
            iconPosition="start"
            className="busy menu-trigger bg-[#292636] text-white"
            material="tinted"
          />
        }
      >
        {label}
        <ChevronDown className="menu-arrow" aria-hidden />
      </PopoverTrigger>
      <Dropdown align="end" className="swap-panel">
        <PopoverTitle>{label}</PopoverTitle>
        <PopoverDescription className="choice-description">
          {choice
            ? 'Вес учитывает ваши подходы и нагрузку сегодня.'
            : 'В зале нет доступных аналогов для этого движения.'}
        </PopoverDescription>
        <div className="min-h-0 overflow-y-auto choices">
          {options.map((o) => (
            <button key={o.station.id} type="button" aria-pressed={choice === o} onClick={() => pick(o.station.id)}>
              <span>
                {o.station.name}
                <small>
                  {o.trial ? 'Пристрелочный' : 'По истории'}
                  {o.station.paired ? ' · на гантель' : ''}
                  {o.station.equipmentType === 'bodyweight_assisted' ? ' · противовес' : ''}
                </small>
              </span>
              <strong>{fmt(o.kg)} кг</strong>
              <Check aria-hidden size={16} />
            </button>
          ))}
        </div>
        <div className="setup-actions choice-footer">
          <PopoverClose>Отмена</PopoverClose>
          {choice && (
            <PopoverClose
              className="confirm-primary"
              onClick={() => {
                confirmed.current = choice
              }}
            >
              Заменить
            </PopoverClose>
          )}
        </div>
      </Dropdown>
    </Popover>
  )
}
export function effectiveLabel(station: Station, kg: number, body: number) {
  if (station.equipmentType === 'bodyweight_plus' && kg === 0) return 'Свой вес · ' + fmt(body) + ' кг'
  return station.equipmentType === 'dumbbell' && station.paired
    ? 'Пара · ' + fmt(kg * 2) + ' кг'
    : station.equipmentType.startsWith('bodyweight')
      ? 'Нагрузка · ' + fmt(load(station, kg, body)) + ' кг'
      : ''
}
