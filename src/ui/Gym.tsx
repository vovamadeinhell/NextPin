import { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  Dumbbell,
  Eye,
  EyeOff,
  Layers,
  ListChecks,
  PersonStanding,
  Plus,
  Star,
  Camera,
  X,
} from 'lucide-react'
import { GlassButton, GlassTabs } from '@/components/liquid-glass'
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import { GlassSearch, type GlassSearchProps } from '@/components/liquid-glass/glass-search'
import { toast } from '@/components/liquid-glass/glass-toast'
import { catalog, programs, muscleNames, weights, plateSizes } from '@/domain'
import { profileLabel, supportsStack } from '@/domain/stack'
import { active, bodyKg, canRemoveExercise, stations, stoppedForPain } from '@/state'
import { uid } from '@/client'
import type { Diary, Muscle, Station } from '@/model'
import { change, fmt, typeNames } from './common'
import { go, openPrograms, useNav } from './navigation'
import { ProgramLibrary, ProgramShortcut } from './Programs'
import { Picker } from './Dropdown'
import { useOptionSearch, type Option } from './OptionList'
import { numberKg, StackSettings } from './StackSettings'
import { RemoveExercise } from './RemoveExercise'
import { Venues, StationPhoto } from './Venues'
import './gym.css'

const inputs = ['baseWeightKg', 'maxKg', 'stepKg', 'microKg'] as const
const labels = { baseWeightKg: 'База, кг', maxKg: 'Максимум, кг', stepKg: 'Шаг, кг', microKg: 'Микровес, кг' }

function Custom({ close, diary }: { close: (id?: string) => void; diary: Diary }) {
  const [base, choose] = useState(catalog[0])
  const [name, rename] = useState('')
  const [plates, pick] = useState<readonly number[]>(plateSizes)
  const [fields, set] = useState<Partial<Record<(typeof inputs)[number], string>>>({})
  const form = useRef<HTMLFormElement>(null)
  useLayoutEffect(() => {
    form.current?.querySelector('input')?.focus({ preventScroll: true })
    form.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  const station = { ...base, ...(base.plates ? { plates: [...plates] } : {}) }
  const stack = supportsStack(base)
  for (const key of inputs)
    if (fields[key] !== undefined) station[key] = stack ? numberKg(fields[key]) : Number(fields[key])
  if (station.microKg === 0) delete station.microKg
  const grid = weights(station, bodyKg(diary) || 450)
  const issue = Object.values(fields).includes('')
    ? 'Заполните все поля веса.'
    : !plates.length
      ? 'Выберите хотя бы один номинал дисков.'
      : station.microKg && station.stepKg && station.microKg >= station.stepKg
        ? 'Микровес должен быть меньше шага.'
        : !grid.length
          ? stack
            ? 'Проверьте максимум и шаг от 0,1 кг. Укажите до двух знаков после запятой.'
            : 'Проверьте границы веса и шаг. Используйте значения, кратные 0,25 кг.'
          : name && !name.trim()
            ? 'Название не может состоять из пробелов.'
            : ''
  return (
    <form
      ref={form}
      className="panel custom-station"
      onSubmit={(e) => {
        e.preventDefault()
        if (issue || !name.trim()) return
        const defaultKg = grid.includes(base.defaultKg) ? base.defaultKg : grid[0]
        const id = uid()
        change(
          {
            type: 'custom',
            station: { ...station, id, templateId: base.id, name: name.trim(), defaultKg, aliases: [] },
          },
          () => {
            close(id)
            toast.success('Тренажёр добавлен')
          },
        )
      }}
    >
      <h2>Свой тренажёр</h2>
      <label className="field">
        Название
        <input
          required
          maxLength={100}
          placeholder="Например, Жим у окна"
          value={name}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      <div className="field">
        Движение и механизм
        <Picker
          label="Движение и механизм"
          value={base.id}
          search="Найти тренажёр"
          options={catalog.map((s) => ({ value: s.id, label: s.name, keywords: s.aliases }))}
          onChange={(value) => {
            choose(catalog.find((s) => s.id === value)!)
            set({})
            pick(plateSizes)
          }}
        />
      </div>
      <p className="custom-kind">
        {typeNames[base.equipmentType]} · {muscleNames[base.primary]}
      </p>
      <div className="custom-grid">
        {inputs.map(
          (k) =>
            base[k] !== undefined && (
              <label className="field" key={k}>
                {labels[k]}
                <input
                  type={stack ? 'text' : 'number'}
                  inputMode="decimal"
                  required
                  min={k === 'baseWeightKg' || k === 'microKg' ? 0 : 0.25}
                  max={base.equipmentType === 'dumbbell' ? 50 : 1500}
                  step={stack ? undefined : '0.25'}
                  value={fields[k] ?? base[k]}
                  onChange={(e) => set({ ...fields, [k]: e.target.value })}
                />
              </label>
            ),
        )}
      </div>
      {base.microKg && <p className="custom-kind">Нет микровеса? Укажите 0.</p>}
      {base.plates && (
        <fieldset>
          <legend>Доступные диски, кг</legend>
          <div className="plate-options">
            {plateSizes.map((p) => (
              <label key={p}>
                <input
                  type="checkbox"
                  checked={plates.includes(p)}
                  onChange={(e) => pick(e.target.checked ? [...plates, p] : plates.filter((v) => v !== p))}
                />{' '}
                {fmt(p)}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <p role="status" className={issue ? 'warning' : 'muted'}>
        {issue || grid.slice(0, 5).map(fmt).join(' · ') + (grid.length > 5 ? ' … ' + fmt(grid.at(-1)!) : '') + ' кг'}
      </p>
      {supportsStack(base) && (
        <p className="muted">
          После создания откройте «Настроить зал», чтобы выбрать готовую шкалу или ввести отметки с плит.
        </p>
      )}
      <div className="custom-actions">
        <GlassButton type="button" onClick={() => close()}>
          Отмена
        </GlassButton>
        <GlassButton type="submit" material="tinted" className="bg-[#b19aff] text-[#170e2c]" disabled={!!issue}>
          Создать
        </GlassButton>
      </div>
    </form>
  )
}
const zones = [
  { value: 'all', label: 'Все' },
  { value: 'upper', label: 'Верх' },
  { value: 'lower', label: 'Низ' },
  { value: 'core', label: 'Кор' },
]
function zone(s: Station) {
  if (['glutes', 'hamstrings', 'quads', 'adductors', 'calves'].includes(s.primary)) return 'lower'
  return s.primary === 'core' ? 'core' : 'upper'
}
export default function Gym({ diary }: { diary: Diary }) {
  const library = useNav((n) => n.library)
  if (library !== undefined) return <ProgramLibrary diary={diary} selected={library} />
  return (
    <>
      <div className="row between gym-heading">
        <h1>Мой зал</h1>
        <ProgramShortcut diary={diary} compact />
      </div>
      <Directory key={diary.gym?.id ?? 'home'} diary={diary} />
    </>
  )
}
// Keep keystrokes local to the search field instead of rerendering the entire equipment list.
function GymSearch({
  stations,
  layers,
  onAction,
}: Pick<GlassSearchProps, 'layers' | 'onAction'> & {
  stations: (Option & { status?: string; type: string })[]
}) {
  const [query, setQuery] = useState('')
  const { items, exactCount } = useOptionSearch(stations, query)
  const typed = query.trim().toLowerCase()
  return (
    <GlassSearch
      label="Поиск по залу"
      className="w-full"
      tempo="quick"
      placeholder="Поиск по залу"
      empty="Совпадений нет"
      onQueryChange={setQuery}
      onAction={onAction}
      layers={[
        {
          value: 'station',
          label: 'Тренажёры',
          icon: <Dumbbell />,
          items: items.map(({ value, label, status, type }, i) => {
            // GlassSearch ranks label prefixes above keyword matches. For an exact
            // synonym keep the canonical name visible and promote the typed alias.
            const alias =
              i < exactCount && !label.toLowerCase().replaceAll('ё', 'е').startsWith(typed.replaceAll('ё', 'е'))
            return {
              value,
              label: alias ? typed[0].toUpperCase() + typed.slice(1) : label,
              keywords: [typed],
              description: alias ? [status, label].filter(Boolean).join(' · ') : (status ?? type),
            }
          }),
        },
        ...layers,
      ]}
    />
  )
}

function Directory({ diary: d }: { diary: Diary }) {
  const session = active(d)
  const [filter, pick] = useState('all')
  const [onlyStars, stars] = useState(false)
  const [photo, showPhoto] = useState('')
  const [custom, show] = useState(false)
  const [plan, select] = useState(session ? -1 : 0)
  const [edit, manage] = useState(false)
  const [candidate, choose] = useState<string>()
  const equipment = stations(d)
  const all = [...equipment.slice(catalog.length).reverse(), ...equipment.slice(0, catalog.length)]
  const available = all.filter((s) => !d.hidden.includes(s.id))
  const searchable = edit ? all : onlyStars ? available.filter((s) => d.favorites?.includes(s.id)) : available
  const firstStation = !session && available.find((s) => s.id === candidate)
  const directory = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const muscle = zones.some((z) => z.value === filter) ? undefined : muscleNames[filter as Muscle]
  const filtered = searchable.filter((s) => filter === 'all' || zone(s) === filter || s.primary === filter)
  useLayoutEffect(() => {
    list.current?.scrollTo(0, 0)
  }, [filter, onlyStars, edit])
  function closeCustom(id?: string) {
    show(false)
    if (id) {
      manage(false)
      stars(false)
      pick('all')
    }
    requestAnimationFrame(() => {
      const target = id ? document.getElementById('station-' + id) : document.getElementById('new-station')
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'nearest' })
    })
  }
  const current = programs[plan]
  const programIds = current?.stationIds.filter((x) => !d.hidden.includes(x)) ?? []
  const open = (id: string) => {
    const done = () => go('workout', id)
    if (session) {
      if (session.stationIds.includes(id)) done()
      else if (stoppedForPain(session, id)) toast('Вы отметили дискомфорт. Выберите другое упражнение.')
      else change({ type: 'add', sessionId: session.id, stationId: id }, done)
    } else choose(id)
  }
  function start(name: string, stationIds: string[]) {
    change({ type: 'start', session: { id: uid(), name, stationIds, sets: [], startedAt: Date.now() } }, () =>
      go('workout', stationIds[0]),
    )
  }
  return (
    <div className="stack gym">
      <Venues
        diary={d}
        only={onlyStars}
        toggle={() => {
          stars(!onlyStars)
          manage(false)
          pick('all')
        }}
      />
      <div
        className="search-area"
        onFocus={(event) => {
          if (event.target instanceof HTMLInputElement && window.innerHeight < 680)
            event.currentTarget.scrollIntoView({ block: 'start', behavior: 'instant' })
        }}
      >
        <GymSearch
          stations={searchable.map((s) => ({
            value: s.id,
            label: s.name,
            keywords: s.aliases,
            type: typeNames[s.equipmentType],
            status:
              edit && d.hidden.includes(s.id)
                ? 'Скрыт'
                : stoppedForPain(session, s.id)
                  ? 'Отмечен дискомфорт'
                  : profileLabel(s),
          }))}
          layers={[
            {
              value: 'muscle',
              label: 'Мышцы',
              icon: <PersonStanding />,
              items: Object.entries(muscleNames).map(([value, label]) => ({ value, label })),
            },
            {
              value: 'plan',
              label: 'Программы',
              icon: <ListChecks />,
              items: [
                ...(d.programs ?? []).map((p) => ({
                  value: 'personal-' + p.id,
                  label: p.name,
                  description: 'Мои программы',
                })),
                ...programs.map((p, i) => ({ value: String(i), label: p.name })),
              ],
            },
          ]}
          onAction={(item, layer) => {
            if (layer.value === 'station') {
              if (!edit) return open(item.value)
              pick('all')
              requestAnimationFrame(() => {
                const target = document.getElementById('station-' + item.value)
                target?.focus({ preventScroll: true })
                target?.scrollIntoView({ block: 'center' })
              })
            } else if (layer.value === 'plan') {
              if (item.value.startsWith('personal-')) return openPrograms(item.value.slice('personal-'.length))
              select(+item.value)
              requestAnimationFrame(() => {
                const target = document.getElementById('program-' + item.value)
                target?.querySelector('button')?.focus({ preventScroll: true })
                target?.scrollIntoView({ block: 'nearest' })
              })
            } else {
              pick(item.value)
              requestAnimationFrame(() => directory.current?.scrollIntoView({ block: 'start' }))
            }
          }}
        />
      </div>
      {firstStation && (
        <GlassDialog
          alert
          defaultOpen
          onOpenChangeComplete={(opened) => {
            if (!opened) choose(undefined)
          }}
        >
          <GlassDialogContent>
            <GlassDialogTitle>Начать тренировку?</GlassDialogTitle>
            <GlassDialogDescription className="min-h-0 overflow-y-auto wrap-anywhere">
              Первое упражнение — «{firstStation.name}». Другие упражнения можно добавить по ходу тренировки.
            </GlassDialogDescription>
            <GlassDialogFooter>
              <GlassDialogClose>Отмена</GlassDialogClose>
              <GlassDialogClose
                className="confirm-primary"
                variant="solid"
                onClick={() => start('Свободная тренировка', [firstStation.id])}
              >
                Начать
              </GlassDialogClose>
            </GlassDialogFooter>
          </GlassDialogContent>
        </GlassDialog>
      )}
      <div className={session ? 'gym-grid' : 'gym-grid starting'}>
        <section ref={directory} className="panel stack directory">
          <div className="row between wrap directory-heading">
            <h2>
              Тренажёры <span aria-live="polite">{filtered.length}</span>
            </h2>
            <button
              className="text-btn"
              aria-pressed={edit}
              onClick={() => {
                stars(false)
                manage(!edit)
                showPhoto('')
              }}
            >
              {edit ? 'Готово' : 'Настроить зал'}
            </button>
          </div>
          <div className="zone-filters">
            <GlassTabs
              aria-label="Зона зала"
              options={zones}
              value={muscle ? null : filter}
              onValueChange={pick}
              className="w-full [&_button]:flex-1 [&_button]:!px-1"
              highlightClassName="bg-[#584481]"
            />
            {muscle && (
              <button className="text-btn row" aria-label={'Снять фильтр «' + muscle + '»'} onClick={() => pick('all')}>
                {muscle} <X size={16} />
              </button>
            )}
            {edit && (
              <p className="muted">
                Шкала веса — кнопка <Layers size={16} className="inline" aria-hidden /> справа. Нажмите на название,
                чтобы скрыть или вернуть тренажёр. {session && 'Тренажёры из текущего плана скрыть нельзя.'}
              </p>
            )}
          </div>
          <div className="equipment-list" ref={list}>
            {!filtered.length && (
              <p role="status" className="muted">
                {onlyStars
                  ? 'В избранном нет упражнений для этого фильтра. Снимите фильтр и нажмите звезду рядом с упражнением.'
                  : 'Нет доступных тренажёров. Откройте «Настроить зал», чтобы вернуть скрытые.'}
              </p>
            )}
            {filtered.map((s) => {
              const chosen = session?.stationIds.includes(s.id)
              const removable = !edit && session && chosen && canRemoveExercise(session, s.id)
              const stopped = stoppedForPain(session, s.id)
              const hidden = d.hidden.includes(s.id)
              return (
                <div className="equipment-row" key={s.id}>
                  <button
                    type="button"
                    id={'station-' + s.id}
                    aria-pressed={edit ? !hidden : undefined}
                    aria-label={edit ? (chosen ? 'В плане. ' : hidden ? 'Показать. ' : 'Скрыть. ') + s.name : undefined}
                    disabled={edit ? chosen : stopped && !chosen}
                    className="catalog-item row between"
                    onClick={() => (edit ? change({ type: 'hide', stationId: s.id, hidden: !hidden }) : open(s.id))}
                  >
                    {d.photos?.[s.id] && <img className="station-thumb" src={d.photos[s.id]} alt="" loading="lazy" />}
                    <span>
                      {s.name}
                      <small>
                        {muscleNames[s.primary]} · {profileLabel(s) ?? typeNames[s.equipmentType]}
                        {stopped && !edit ? ' · Дискомфорт' : chosen ? ' · В плане' : hidden ? ' · Скрыт' : ''}
                      </small>
                    </span>
                    {edit ? (
                      hidden ? (
                        <EyeOff />
                      ) : (
                        <Eye />
                      )
                    ) : removable ? null : chosen ? (
                      <Check />
                    ) : stopped ? null : session ? (
                      <Plus />
                    ) : (
                      <ArrowRight />
                    )}
                  </button>
                  {removable && <RemoveExercise session={session} equipment={all} station={s} />}
                  {edit && <StackSettings station={s} diary={d} compact />}
                  {edit ? (
                    <button
                      className="station-tool"
                      aria-label={'Фото · ' + s.name}
                      aria-expanded={photo === s.id}
                      onClick={() => showPhoto(photo === s.id ? '' : s.id)}
                    >
                      <Camera size={18} />
                    </button>
                  ) : (
                    <button
                      className="station-tool"
                      role="checkbox"
                      aria-label={'В избранное · ' + s.name}
                      aria-checked={!!d.favorites?.includes(s.id)}
                      onClick={() => change({ type: 'favorite', stationId: s.id, value: !d.favorites?.includes(s.id) })}
                    >
                      <Star size={17} fill={d.favorites?.includes(s.id) ? 'currentColor' : 'none'} />
                    </button>
                  )}
                  {edit && photo === s.id && <StationPhoto station={s} diary={d} />}
                </div>
              )
            })}
          </div>
        </section>
        <div className="gym-tools">
          {custom ? (
            <Custom close={closeCustom} diary={d} />
          ) : (
            <GlassButton id="new-station" size="lg" icon={<Plus />} onClick={() => show(true)}>
              Свой тренажёр
            </GlassButton>
          )}
          <section className="panel stack" id="programs">
            <h2>Программы</h2>
            {session && <p className="muted">Новая программа доступна после завершения тренировки.</p>}
            <div>
              {programs.map((p, i) => (
                <div key={p.name} id={'program-' + i}>
                  <button
                    className="row between catalog-item"
                    aria-expanded={plan === i}
                    onClick={() => select(plan === i ? -1 : i)}
                  >
                    {p.name}
                    <span className="row">
                      {p.stationIds.filter((id) => !d.hidden.includes(id)).length} упр. <ChevronDown size={16} />
                    </span>
                  </button>
                  {plan === i && (
                    <div className="program-detail">
                      {programIds.length ? (
                        <ol>
                          {programIds.map((id) => (
                            <li key={id}>{all.find((s) => s.id === id)?.name}</li>
                          ))}
                        </ol>
                      ) : (
                        <p>Включите тренажёры в настройках зала.</p>
                      )}
                      {!session && (
                        <GlassButton disabled={!programIds.length} onClick={() => start(p.name, programIds)}>
                          Начать тренировку
                        </GlassButton>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
