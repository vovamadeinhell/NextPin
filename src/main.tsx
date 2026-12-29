import { Activity, lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Popover, PopoverClose, PopoverTitle, PopoverTrigger } from '@ui-sdk/react/popover'
import { Dropdown } from './ui/Dropdown'
import { OptionList } from './ui/OptionList'
import { RemoveExercise } from './ui/RemoveExercise'
import type { Diary, Session } from './model'
import {
  BookOpen,
  ChevronDown,
  ListChecks,
  Dumbbell,
  LayoutGrid,
  MessageCircle,
  PersonStanding,
  Settings2,
  X,
} from 'lucide-react'
import { GlassButton, setGlassTempo } from '@/components/liquid-glass'
import { GlassSurfaceProvider } from '@/components/liquid-glass/glass-surface'
import { GlassTabBar, GlassTabBarPanel } from '@/components/liquid-glass/glass-tab-bar'
import { GlassToaster } from '@/components/liquid-glass/glass-toast'
import { Workout, Rest } from './ui/Workout'
import { Chat } from './ui/Chat'
import { touchDevice } from './ui/common'
import Settings, { Conflict } from './ui/Settings'
import { go, useNav } from './ui/navigation'
import { boot, mode, sync, useJournal } from './client'
import { Muscles } from './anatomy'
import { active, stations, stoppedForPain, restDeadline } from './state'
import { nextExercise } from './programs'
import './style.css'

// On touch devices the lenses can sample the background without rasterizing
// the entire moving workout, gym or diary on each frame of a scroll.
if (touchDevice) setGlassTempo('quick')

const DiaryPage = lazy(() => import('./ui/Diary'))
const Gym = lazy(() => import('./ui/Gym'))
const tabs = [
  { value: 'workout', label: 'Тренировка', icon: <Dumbbell /> },
  { value: 'gym', label: 'Зал', icon: <LayoutGrid /> },
  { value: 'muscles', label: 'Мышцы', icon: <PersonStanding /> },
  { value: 'diary', label: 'Дневник', icon: <BookOpen /> },
] as const

function PlanMenu({ diary, session }: { diary: Diary; session: Session }) {
  const selected = useNav((n) => n.stationId)
  const ids = session.stationIds
  const index = Math.max(0, ids.indexOf(selected))
  const [open, setOpen] = useState(false)
  const id = useId()
  const fullPlan = useRef(false)
  const equipment = stations(diary)
  return (
    <Popover
      presentation="popover"
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(visible) => {
        if (visible || !fullPlan.current) return
        fullPlan.current = false
        const plan = document.getElementById('exercise-plan')
        plan?.scrollIntoView({ block: 'start' })
        plan?.focus({ preventScroll: true })
      }}
    >
      <PopoverTrigger className="plan-jump row menu-trigger">
        <ListChecks size={16} />
        План · {index + 1} из {ids.length}
        <ChevronDown size={14} className="menu-arrow" />
      </PopoverTrigger>
      <Dropdown align="end" className="plan-menu" initialFocus="[role=listbox]">
        <PopoverTitle>План тренировки</PopoverTitle>
        <OptionList
          id={id}
          label="Упражнения в плане"
          value={ids[index]}
          options={ids.map((value, i) => ({
            value,
            label:
              i +
              1 +
              '. ' +
              equipment.find((s) => s.id === value)!.name +
              (stoppedForPain(session, value) ? ' · Дискомфорт' : ''),
          }))}
          onChoose={(stationId) => {
            setOpen(false)
            go('workout', stationId)
          }}
        />
        <div className="plan-menu-actions">
          <PopoverClose
            className="text-btn"
            onClick={() => {
              fullPlan.current = true
            }}
          >
            Открыть весь план
          </PopoverClose>
          <RemoveExercise session={session} equipment={equipment} onClose={() => setOpen(false)} />
        </div>
      </Dropdown>
    </Popover>
  )
}

function App() {
  const { status, diary, count } = useJournal()
  const page = useNav((n) => n.page)
  const settings = page === 'settings'
  const [previous, back] = useState(page)
  const section = settings ? previous : page
  const lastPage = useRef(page)
  useEffect(() => {
    // After a rotation the trigger can end up below the dock. Keep the outer
    // trigger in the scroll area so the SDK can position nested menus from it.
    const keepAnchor = () => {
      const trigger = document.querySelector('.app-scroll [data-slot="popover-trigger"][aria-expanded="true"]')
      trigger?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    }
    window.addEventListener('resize', keepAnchor)
    return () => window.removeEventListener('resize', keepAnchor)
  }, [])
  useLayoutEffect(() => {
    if (lastPage.current === page) return
    lastPage.current = page
    document.getElementById('mini-app')?.scrollIntoView({ block: 'start', behavior: 'instant' })
  }, [page])
  const current = active(diary)
  const lastPlan = useRef<Session | undefined>(undefined)
  useLayoutEffect(() => {
    const before = lastPlan.current
    lastPlan.current = current
    if (!current || before?.id !== current.id) return
    // A chat action can also remove or replace exercises while this view is open.
    const removed = before.stationIds.filter((id) => !current.stationIds.includes(id))
    if (!removed.length) return
    const nav = useNav.getState()
    const drafts = { ...nav.drafts }
    for (const id of removed) delete drafts[current.id + '_' + id]
    const selected = nav.stationId || before.stationIds[0]
    if (!removed.includes(selected)) {
      useNav.setState({ drafts })
      return
    }
    const index = before.stationIds.indexOf(selected) - removed.indexOf(selected)
    const stationId = current.stationIds[Math.min(index, current.stationIds.length - 1)]
    useNav.setState({ drafts, stationId, stay: true })
    if (nav.page === 'workout')
      document.getElementById('mini-app')?.scrollIntoView({ block: 'start', behavior: 'instant' })
  }, [current])
  const latest = current?.sets.at(-1)
  const deadline = restDeadline(diary)
  const previousSession = useRef<typeof current>(undefined)
  useEffect(() => {
    const before = previousSession.current
    previousSession.current = current
    if (!latest || !current) {
      if (current && current.id !== before?.id && current.goals) {
        useNav.setState({ stationId: current.stationIds[0], restUntil: 0 })
      } else if (before) useNav.setState({ restUntil: 0 })
      return
    }
    // Adjusting a timer must never take the user back from another exercise.
    const newSet = current.id !== before?.id || latest.id !== before.sets.at(-1)?.id
    // A shortened deadline can pass between the click and this render. Keep
    // the running timer mounted for its last tick, but never replay it on boot.
    const running = !newSet && useNav.getState().restUntil > 0
    const restUntil = running || deadline > Date.now() ? deadline : 0
    // A Telegram webview may reopen from scratch after a rest alert. Respect
    // a manual choice on reload, and don't replay an already elapsed signal.
    const key = 'nextpin.stay.' + mode
    const stamp = latest.id + '.' + latest.at + '.'
    if (newSet) {
      const saved = sessionStorage.getItem(key)
      const pinned = saved?.startsWith(stamp) ? saved.slice(stamp.length) : ''
      const stay = current.stationIds.includes(pinned)
      if (!deadline) {
        // A manual finish clears the server timer. Its destination is still
        // pinned to this set in the current tab, just like a manual choice.
        useNav.setState({ restUntil: 0, ...(!before && stay && { stay, stationId: pinned }) })
        return
      }
      const equipment = stations(diary)
      const station = equipment.find((s) => s.id === latest.stationId)
      const next = !restUntil && station ? nextExercise(current, station, equipment) : undefined
      const resume = stay ? pinned : (next?.id ?? latest.stationId)
      const implicitFirst = !restUntil && !stay && !next && current.stationIds[0] === resume
      useNav.setState({ restUntil, stay, stationId: implicitFirst ? '' : resume })
    } else useNav.setState({ restUntil })
    if (!deadline) return
    return useNav.subscribe((nav, prior) => {
      if (nav.stay && nav.stationId && (!prior.stay || nav.stationId !== prior.stationId))
        sessionStorage.setItem(key, stamp + nav.stationId)
    })
  }, [current?.id, latest?.id, latest?.at, deadline])
  if (status === 'loading')
    return (
      <div className="notice" role="status">
        Открываем дневник…
      </div>
    )
  if (['deleted', 'error', 'auth', 'storage'].includes(status))
    return (
      <div className="notice stack" role="alert">
        <img src="./pin.svg" width="44" alt="NextPin" />
        {status === 'deleted'
          ? 'Профиль удалён'
          : status === 'auth'
            ? 'Откройте Mini App из чата Telegram ещё раз.'
            : status === 'storage'
              ? 'Не удалось открыть локальный дневник. Проверьте доступ к хранилищу браузера.'
              : 'Сервер недоступен.'}
        <GlassButton onClick={() => location.reload()}>
          {status === 'deleted' ? 'Начать заново' : 'Повторить'}
        </GlassButton>
      </div>
    )
  return (
    <>
      <div className={mode === 'simulator' ? 'app-shell sim' : 'app-shell'}>
        <div className="app-scroll" data-glass-skip={touchDevice ? '' : undefined}>
          {mode === 'simulator' && <Chat />}
          <div className="workspace" id="mini-app">
            <header className="top row between">
              <button className="logo row" aria-label="NextPin · К тренировке" onClick={() => go('workout')}>
                <img src="./pin.svg" alt="" />
                NextPin
              </button>
              <p className="slogan">Right weight. Every set.</p>
              {status === 'ready' && count > 0 && (
                <span className="sync-pending" role="status">
                  Синхронизация · {count}
                </span>
              )}
              <div className="row top-actions">
                {current && page === 'workout' && <PlanMenu diary={diary} session={current} />}
                {mode !== 'telegram' && <span className="mode">{mode === 'demo' ? 'Демо' : 'Mini App'}</span>}
                {mode === 'simulator' && (
                  <button
                    aria-label="Чат"
                    className="to-chat row"
                    onClick={() => {
                      const chat = document.getElementById('sim-chat')
                      chat?.scrollIntoView({ block: 'start' })
                      chat?.focus({ preventScroll: true })
                    }}
                  >
                    <MessageCircle size={17} />
                    Чат
                  </button>
                )}
                {mode === 'demo' && (
                  <button className="text-btn desktop-gym row" onClick={() => go('gym')}>
                    <LayoutGrid size={17} />
                    Мой зал
                  </button>
                )}
                <GlassButton
                  aria-label={settings ? 'Закрыть настройки' : 'Настройки'}
                  material="tinted"
                  className="w-10 bg-[#252532] !px-0 text-white"
                  icon={settings ? <X /> : <Settings2 />}
                  onClick={() => {
                    if (!settings) back(page)
                    go(settings ? previous : 'settings')
                  }}
                />
              </div>
            </header>
            <main>
              {status === 'conflict' && <Conflict />}
              {status === 'offline' && (
                <div className="sync" role="status">
                  Нет связи{count > 0 && ' · В очереди ' + count}
                  <button onClick={() => void sync()}>Повторить</button>
                </div>
              )}
              <Suspense fallback={<div role="status">Загрузка…</div>}>
                <Activity mode={settings ? 'hidden' : 'visible'}>
                  {section === 'workout' && <Workout diary={diary} />}
                  {section === 'gym' && <Gym diary={diary} />}
                  {section === 'muscles' && (
                    <>
                      <h1>Карта мышц</h1>
                      <Muscles diary={diary} />
                    </>
                  )}
                  {section === 'diary' && (
                    <>
                      <h1>Дневник</h1>
                      <DiaryPage diary={diary} />
                    </>
                  )}
                </Activity>
                {settings && (
                  <>
                    <h1 className="settings-title">Настройки</h1>
                    <Settings diary={diary} />
                  </>
                )}
              </Suspense>
            </main>
          </div>
        </div>
        <div
          className="dock"
          onClickCapture={(event) => {
            if (event.target instanceof Element && event.target.closest('[role="tab"][aria-selected="true"]')) {
              document.getElementById('mini-app')?.scrollIntoView({ block: 'start', behavior: 'instant' })
            }
          }}
        >
          <Rest />
          {!settings && (
            <GlassTabBar
              items={tabs}
              lens="liquid"
              value={page}
              onValueChange={(v) => go(v)}
              aria-label="Разделы NextPin"
              style={{ width: 'min(422px, 100%)' }}
            >
              {tabs.map((t) => (
                <GlassTabBarPanel key={t.value} value={t.value} className="sr-only">
                  {t.label}
                </GlassTabBarPanel>
              ))}
            </GlassTabBar>
          )}
        </div>
      </div>
      <GlassToaster title="Уведомления" labels={{ less: 'Свернуть', clear: 'Очистить' }} side="top" align="center" />
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  <GlassSurfaceProvider surface="hybrid">
    <App />
  </GlassSurfaceProvider>,
)
void boot()
