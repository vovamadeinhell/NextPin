import { useState } from 'react'
import { Layers } from 'lucide-react'
import { Popover, PopoverClose, PopoverTitle, PopoverTrigger } from '@ui-sdk/react/popover'
import { toast } from '@/components/liquid-glass/glass-toast'
import { stackProfileSchema, type Diary, type StackProfile, type Station } from '@/model'
import { weights } from '@/domain'
import { matrixOptions, matrixSettings, profileLabel, supportsStack } from '@/domain/stack'
import { active } from '@/state'
import { change, fmt } from './common'
import { Dropdown, Picker } from './Dropdown'
import { clearDraft } from './navigation'
import './setup.css'
import './stack-settings.css'

const options = [
  { value: 'standard', label: 'Стандартная' },
  ...matrixOptions,
  { value: 'metric', label: 'Свой шаг' },
  { value: 'labels', label: 'По отметкам' },
]
const fields = {
  startKg: 'Первая плита, кг',
  stepKg: 'Шаг, кг',
  maxKg: 'Максимум, кг',
  microKg: 'Микровес, кг',
} as const
type Metric = Record<keyof typeof fields, string>
type Props = { station: Station; diary: Diary }

export function numberKg(input: string) {
  const value = input.trim()
  return /^\d{1,4}([,.]\d{1,2})?$/.test(value) ? Number(value.replace(',', '.')) : NaN
}

function parseProfile(kind: string, metric: Metric, marks: string): StackProfile | string | null {
  if (kind === 'standard') return null
  if (kind === 'labels') {
    const labels = marks
      .trim()
      .split(/[,;]\s+|[;\s]+/)
      .map(numberKg)
    const parsed = stackProfileSchema.safeParse({ kind, labels })
    if (parsed.success) return parsed.data
    if (labels.length < 2 || labels.length > 100) return 'Укажите от 2 до 100 отметок.'
    if (labels.some((v) => !(v > 0 && v <= 1500))) return 'Укажите вес от 0,01 до 1500 кг с точностью до сотых.'
    return 'Расположите отметки по возрастанию без повторов.'
  }
  if (kind === 'metric') {
    const startKg = numberKg(metric.startKg)
    const stepKg = numberKg(metric.stepKg)
    const maxKg = numberKg(metric.maxKg)
    const microKg = metric.microKg.trim() ? numberKg(metric.microKg) : 0
    const parsed = stackProfileSchema.safeParse({
      kind,
      startKg,
      stepKg,
      maxKg,
      microKg: microKg === 0 ? undefined : microKg,
    })
    if (parsed.success) return parsed.data
    if (!(startKg > 0 && startKg <= 1500 && maxKg > 0 && maxKg <= 1500))
      return 'Укажите вес от 0,01 до 1500 кг с точностью до сотых.'
    if (!(stepKg >= 0.1 && stepKg <= 1500)) return 'Шаг от 0,1 до 1500 кг, до двух знаков после запятой.'
    if (!(microKg >= 0 && microKg < stepKg))
      return 'Микровес должен быть меньше шага. Если его нет, оставьте поле пустым.'
    if (maxKg <= startKg) return 'Максимум должен быть больше веса первой плиты.'
    if (Math.round((maxKg - startKg) * 100) > 500 * Math.round(stepKg * 100))
      return 'Слишком много плит. Увеличьте шаг или уменьшите максимум до 500 шагов.'
    return 'От первой плиты до максимума должно быть целое число шагов.'
  }
  const matrix = matrixOptions.find((option) => option.value === kind)
  return matrix ? { kind: matrix.value } : 'Выберите шкалу из списка.'
}

export function StackSettings({ station, diary, compact }: Props & { compact?: boolean }) {
  const [open, toggle] = useState(false)
  if (!supportsStack(station)) return null
  const label = profileLabel(station)
  return (
    <Popover presentation="popover" open={open} onOpenChange={toggle}>
      <PopoverTrigger
        type="button"
        aria-label={compact ? 'Шкала веса · ' + station.name : 'Шкала веса'}
        aria-description={label}
        title={compact ? 'Шкала веса' : undefined}
        className={'scale-trigger' + (compact ? ' compact' : '')}
        data-custom={!!label}
      >
        <Layers size={17} aria-hidden />
        {!compact && (label?.split(' / ')[0] ?? 'Шкала веса')}
      </PopoverTrigger>
      <Dropdown className="setup-panel stack-settings" align={compact ? 'end' : 'start'}>
        <PopoverTitle>Шкала веса</PopoverTitle>
        {open && <Editor key={station.id} station={station} diary={diary} close={() => toggle(false)} />}
      </Dropdown>
    </Popover>
  )
}

function Editor({ station, diary, close }: Props & { close: () => void }) {
  const { stackProfile: saved, ...base } = station
  const [kind, choose] = useState<string>(saved?.kind ?? 'standard')
  const step = base.stepKg ?? (base.equipmentType === 'cable' ? 2.5 : 5)
  const max = weights(base, 450).at(-1) ?? step
  const metricBase =
    saved?.kind === 'metric'
      ? saved
      : {
          startKg: step,
          stepKg: step,
          maxKg: (Math.round(max * 100) - (Math.round(max * 100) % Math.round(step * 100))) / 100,
          microKg: base.microKg,
        }
  const [metric, update] = useState<Metric>(() => ({
    startKg: String(metricBase.startKg),
    stepKg: String(metricBase.stepKg),
    maxKg: String(metricBase.maxKg),
    microKg: String(metricBase.microKg ?? ''),
  }))
  const [marks, write] = useState(() => (saved?.kind === 'labels' ? saved.labels.join(' ') : ''))
  const profile = parseProfile(kind, metric, marks)
  const dial = profile && typeof profile !== 'string' ? matrixSettings({ ...base, stackProfile: profile }) : []
  function save() {
    if (typeof profile === 'string') return
    change({ type: 'stackProfile', stationId: station.id, profile }, () => {
      const session = active(diary)
      if (session) clearDraft(session.id + '_' + station.id)
      close()
      toast.success('Шкала сохранена')
    })
  }
  return (
    <>
      <div className="setup-form">
        <strong>{station.name}</strong>
        <Picker label="Профиль шкалы" value={kind} options={options} onChange={choose} />
        {kind === 'standard' && (
          <p>
            Шаг {fmt(step)} кг{base.microKg ? ' · микровес +' + fmt(base.microKg) + ' кг' : ' · без микровеса'}.
            Максимум {fmt(max)} кг.
          </p>
        )}
        {kind === 'metric' && (
          <>
            <div className="scale-grid">
              {(Object.keys(fields) as (keyof Metric)[]).map((key) => (
                <label className="field" key={key}>
                  {fields[key]}
                  <input
                    inputMode="decimal"
                    maxLength={20}
                    value={metric[key]}
                    placeholder={key === 'microKg' ? 'Нет' : undefined}
                    onChange={(e) => update({ ...metric, [key]: e.target.value })}
                  />
                </label>
              ))}
            </div>
            <p>Максимум — вес последней плиты. Нет микровеса? Оставьте поле пустым.</p>
          </>
        )}
        {kind === 'labels' && (
          <>
            <label className="field">
              Отметки, кг
              <textarea
                rows={3}
                maxLength={1000}
                value={marks}
                onChange={(e) => write(e.target.value)}
                placeholder="4,5 9 13,5 18 22,5"
              />
            </label>
            <p>Перепишите отметки с плит по порядку через пробел или с новой строки.</p>
          </>
        )}
        {dial.length > 0 && (
          <p>
            На ручке указаны фунты (lb). Шаг {fmt(dial[1].dialLb)} lb ≈ {fmt(dial[1].dialKg)} кг. С микровесом до{' '}
            {fmt(dial.at(-1)!.kg)} кг.
          </p>
        )}
        {station.equipmentType === 'bodyweight_assisted' && <p>Для подхода доступны противовесы меньше вашего веса.</p>}
        {typeof profile === 'string' && (
          <p className="warning" role="status">
            {profile}
          </p>
        )}
      </div>
      <div className="setup-actions">
        <PopoverClose>Отмена</PopoverClose>
        <button type="button" disabled={typeof profile === 'string'} onClick={save}>
          Сохранить
        </button>
      </div>
    </>
  )
}
