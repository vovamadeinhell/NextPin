import { useId, useState, type ComponentProps, type ReactNode } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import type { Station } from '@/model'
import { manualAllowed, matrixFromLb, matrixSettings } from '@/domain/stack'
import { baseWeight } from '@/domain/plateMath'
import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/react/popover'
import { OptionList, type Option } from './OptionList'
import './dropdown.css'

// The SDK keeps the anchor, focus and dismissal stack in sync, including
// when a field opens a second menu inside the setup form.
export function Dropdown({ className, ...props }: ComponentProps<typeof PopoverContent>) {
  return (
    <PopoverContent
      data-glass-skip=""
      className={'dropdown ' + className}
      side="bottom"
      align="start"
      sideOffset={6}
      collisionPadding={8}
      {...props}
    />
  )
}

type WeightInput = { station: Station; bodyKg: number }

type PickerProps = {
  label: string
  value: string
  onChange: (value: string) => void
  search?: string
  children?: ReactNode
  className?: string
  align?: 'start' | 'end' | 'center'
} & (
  | { options: readonly Option[]; numbers?: never; manual?: never }
  | { numbers: number[]; unit?: string; options?: never; manual?: WeightInput }
)

function ManualWeight({ station, bodyKg, choose }: WeightInput & { choose: (value: string) => void }) {
  const [input, setInput] = useState('')
  const [lb, toggle] = useState(false)
  const [error, warn] = useState('')
  const unit = lb ? 'lb' : 'кг'
  const errorId = useId()
  function apply() {
    const value = input.trim()
    if (!/^\d{1,4}([,.]\d{1,2})?$/.test(value)) return warn('Введите число, до двух знаков после запятой.')
    const n = Number(value.replace(',', '.'))
    const kg = lb ? matrixFromLb(station, n) : n
    if (kg === undefined) return warn('Такой отметки в lb нет. Введите свой вес в кг.')
    if (!manualAllowed(station, kg, bodyKg)) {
      const type = station.equipmentType
      if (type === 'bodyweight_assisted') return warn('Противовес должен быть больше нуля и меньше веса тела.')
      const min = ['barbell', 'smith', 'plate_loaded'].includes(type)
        ? baseWeight(station)
        : type === 'bodyweight_plus'
          ? 0
          : 0.01
      return warn('Укажите от ' + min.toLocaleString('ru-RU') + ' до 1500 кг.')
    }
    choose(String(kg))
  }
  return (
    <div className="manual-weight">
      <div className="manual-row">
        <input
          aria-label={'Вес вручную, ' + unit}
          type="text"
          inputMode="decimal"
          enterKeyHint="done"
          autoComplete="off"
          placeholder="Ввести вес"
          value={input}
          aria-invalid={!!error}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            setInput(event.target.value)
            warn('')
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              event.stopPropagation()
              apply()
            }
          }}
        />
        {matrixSettings(station).length ? (
          <div role="group" aria-label="Единица веса">
            {['кг', 'lb'].map((u) => (
              <button
                key={u}
                type="button"
                aria-pressed={unit === u}
                onClick={() => {
                  toggle(u === 'lb')
                  warn('')
                }}
              >
                {u}
              </button>
            ))}
          </div>
        ) : (
          <span>кг</span>
        )}
        <button type="button" className="apply-weight" aria-label="Применить вес" onClick={apply}>
          <Check size={20} />
        </button>
      </div>
      {error && (
        <p id={errorId} role="alert" className="warning">
          {error}
        </p>
      )}
    </div>
  )
}

// Only materialize a potentially large weight grid while the menu is mounted.
function PickerOptions({ picker, id, choose }: { picker: PickerProps; id: string; choose: (v: string) => void }) {
  const lbs = picker.manual && new Map(matrixSettings(picker.manual.station).map((s) => [s.kg, s.totalLb]))
  const options: readonly Option[] =
    picker.options ??
    picker.numbers.map((n) => ({
      value: String(n),
      label: lbs?.has(n)
        ? n.toLocaleString('ru-RU') + ' кг · ' + lbs.get(n)?.toLocaleString('ru-RU') + ' lb'
        : picker.unit
          ? n + ' ' + picker.unit
          : String(n),
    }))
  const current = Number(picker.value)
  const custom = picker.manual && picker.value !== '' && !picker.numbers.includes(current)
  const rows = custom
    ? [...options, { value: picker.value, label: current.toLocaleString('ru-RU') + ' кг · вручную' }].sort(
        (a, b) => Number(a.value) - Number(b.value),
      )
    : options
  return (
    <>
      {picker.manual && <ManualWeight {...picker.manual} choose={choose} />}
      {!!rows.length && (
        <OptionList
          id={id}
          label={picker.label}
          options={rows}
          value={picker.value}
          numeric={!!picker.numbers}
          search={picker.search}
          onChoose={choose}
        />
      )}
    </>
  )
}

export function Picker(props: PickerProps) {
  const { label, value, onChange, className, children, align, search } = props
  const [open, setOpen] = useState(false)
  const id = useId()
  const current = props.options?.find((o) => o.value === value)?.label ?? value
  return (
    <Popover presentation="popover" open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        type="button"
        role="combobox"
        aria-label={label}
        aria-description={current}
        data-value={value}
        className={className ?? 'picker-trigger'}
        // WebKit can focus the parent popover before the click, causing a
        // second tap on a nested trigger to dismiss and immediately reopen it.
        onMouseDown={(event) => {
          if (open) event.preventDefault()
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
          }
        }}
      >
        {children ?? (
          <>
            <span>{current}</span>
            <ChevronDown size={16} aria-hidden />
          </>
        )}
      </PopoverTrigger>
      <Dropdown
        className={'picker-panel' + (search ? ' picker-search' : '') + (props.manual ? ' weight-picker' : '')}
        align={align ?? 'start'}
        aria-label={label}
        initialFocus={props.numbers?.length === 0 ? 'input' : '[role=listbox]'}
        onKeyDownCapture={(event) => {
          // Typing into a focused weight list must never select a partial match.
          if (
            props.manual &&
            (event.target as HTMLElement).getAttribute('role') === 'listbox' &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            /^[0-9.,]$/.test(event.key)
          ) {
            event.currentTarget.querySelector('input')?.focus({ preventScroll: true })
            event.stopPropagation()
          }
        }}
      >
        <PickerOptions
          picker={props}
          id={id}
          choose={(v) => {
            setOpen(false)
            onChange(v)
          }}
        />
      </Dropdown>
    </Popover>
  )
}
