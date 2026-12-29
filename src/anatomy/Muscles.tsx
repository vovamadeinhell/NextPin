import { useEffect, useMemo, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { GlassTabs } from '@/components/liquid-glass'
import { muscleNames, muscleVolume } from '../domain/index.ts'
import { muscleSchema, type Diary, type Muscle } from '../model.ts'
import { Figure } from './Figure.tsx'
import { preferredSide, type Side } from './geometry.ts'
import './muscles.css'

const groups = muscleSchema.options
const categories = {
  empty: { name: 'Нет данных', tone: '#aaaac5' },
  fresh: { name: 'Свежие', tone: '#67e2c0' },
  recovering: { name: 'Восстановление', tone: '#b09aff' },
  tired: { name: 'Усталость', tone: '#ffae88' },
  low: { name: 'Ниже цели', tone: '#ffb08d' },
  target: { name: 'По плану', tone: '#67e2c0' },
  high: { name: 'Выше цели', tone: '#b09aff' },
}
const modes = {
  freshness: {
    title: 'Свежесть за 72 часа',
    caption:
      'Оценка по журналу. Чем меньше недавняя нагрузка, тем выше свежесть. Без подходов за 72 часа она равна 100%.',
    max: 100,
    legend: [categories.tired, categories.recovering, categories.fresh],
    category: (value: number) =>
      value < 50 ? categories.tired : value < 85 ? categories.recovering : categories.fresh,
    units: '%',
  },
  sets: {
    title: 'Объём за 7 дней',
    caption:
      'Цель на неделю — 10–16 подходов. Для основной мышцы подход считается полностью, для вспомогательной — наполовину.',
    max: 16,
    legend: [categories.low, categories.target, categories.high],
    category: (value: number) => (value < 10 ? categories.low : value <= 16 ? categories.target : categories.high),
    units: '',
  },
}

export function Muscles({ diary }: { diary: Diary }) {
  const [mode, setMode] = useState<keyof typeof modes>('freshness')
  const [side, setSide] = useState<Side>('front')
  const [selection, setSelection] = useState<Record<Side, Muscle>>({ front: 'chest', back: 'upperBack' })
  const selected = selection[side]
  const stage = useRef<HTMLElement>(null)
  const hasSets = diary.sessions.some((session) => session.sets.length > 0)
  function select(muscle: Muscle, view: Side) {
    setSide(view)
    setSelection((last) => ({ ...last, [view]: muscle }))
  }
  const [minute, refresh] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => refresh((value) => value + 1), 60_000)
    return () => clearInterval(timer)
  }, [])
  const data = useMemo(() => muscleVolume(diary), [diary, minute])
  const current = modes[mode]
  const category = (muscle: Muscle) => (hasSets ? current.category(data[muscle][mode]) : categories.empty)
  const valueText = (muscle: Muscle) => (hasSets ? data[muscle][mode].toLocaleString('ru-RU') + current.units : '—')
  const pigment = (muscle: Muscle) => {
    const { tone } = category(muscle)
    const sets = data[muscle].sets
    return hasSets && mode === 'sets' && sets < 10 ? `color-mix(in srgb, ${tone} ${45 + sets * 5}%, #141427)` : tone
  }
  const chosen = category(selected)
  return (
    <div className="np-map">
      <div className="np-map-grid">
        <section className="panel np-map-stage" ref={stage} aria-label="Карта нагрузки">
          <div className="np-map-controls">
            <GlassTabs
              aria-label="Режим карты"
              highlightClassName="bg-[#554779]"
              value={mode}
              onValueChange={setMode}
              options={[
                { value: 'freshness', label: 'Свежесть' },
                { value: 'sets', label: 'Объём' },
              ]}
            />
            <GlassTabs
              aria-label="Вид тела"
              highlightClassName="bg-[#554779]"
              value={side}
              onValueChange={setSide}
              options={[
                { value: 'front', label: 'Спереди' },
                { value: 'back', label: 'Сзади' },
              ]}
            />
          </div>
          <div className="np-map-readout" aria-live="polite" aria-atomic="true">
            <div>
              <h2>{muscleNames[selected]}</h2>
              <span style={{ color: chosen.tone }}>
                {hasSets && mode === 'sets' && !data[selected].sets ? 'Без нагрузки' : chosen.name}
              </span>
            </div>
            <div>
              <strong>{valueText(selected)}</strong>
              <span>{mode === 'freshness' ? 'за 72 часа' : 'подх. за 7 дней'}</span>
            </div>
          </div>
          <div className="np-map-body">
            <Figure
              key={side}
              side={side}
              primary={selected}
              color={pigment}
              onSelect={(muscle) => select(muscle, side)}
            />
          </div>
          <div className="np-map-scale">
            {hasSets
              ? current.legend.map(({ name, tone }) => (
                  <span key={name}>
                    <i style={{ backgroundColor: tone }} />
                    {name}
                  </span>
                ))
              : 'Запишите первый подход, чтобы увидеть нагрузку на карте.'}
          </div>
        </section>
        <section className="panel np-map-list" aria-label="Выбор группы мышц">
          <h2>{current.title}</h2>
          <p>{current.caption}</p>
          {groups.map((muscle) => {
            const value = data[muscle][mode]
            const { name, tone } = category(muscle)
            return (
              <button
                type="button"
                key={muscle}
                aria-pressed={selected === muscle}
                aria-label={`${muscleNames[muscle]}, ${valueText(muscle)}, ${name}`}
                onClick={(event) => {
                  select(muscle, preferredSide[muscle])
                  // Preserve the list position for keyboard users navigating between adjacent rows.
                  if (event.detail && stage.current && stage.current.getBoundingClientRect().top < 0) {
                    stage.current.scrollIntoView({ block: 'start', behavior: 'instant' })
                  }
                }}
              >
                <span className="np-map-name">
                  {muscleNames[muscle]}
                  {selected === muscle && <Check aria-hidden size={15} />}
                </span>
                <span className="np-map-track">
                  <i
                    style={{
                      backgroundColor: tone,
                      width: (hasSets ? Math.min(100, (value / current.max) * 100) : 0) + '%',
                    }}
                  />
                </span>
                <strong style={{ color: tone }}>{valueText(muscle)}</strong>
              </button>
            )
          })}
        </section>
      </div>
    </div>
  )
}
