import { create } from 'zustand'
import { z } from 'zod'
import { seed } from './domain/index.ts'
import { diarySchema, type Diary, type Snapshot } from './model.ts'
import { actionSchema, apply, emptyDiary, ExerciseStoppedError, recoverLocalCopy, type Action } from './state.ts'
import { project, reconcile, type Ledger, type Pending } from './queue.ts'

type Telegram = {
  initData: string
  ready(): void
  expand(): void
  isVersionAtLeast?(version: string): boolean
  disableVerticalSwipes?(): void
  setHeaderColor?(color: string): void
  setBackgroundColor?(color: string): void
  setBottomBarColor?(color: string): void
  HapticFeedback?: {
    selectionChanged(): void
    impactOccurred(style: 'medium'): void
    notificationOccurred(type: 'success'): void
  }
}
const tg = (window as Window & { Telegram?: { WebApp?: Telegram } }).Telegram?.WebApp
const meta = document.querySelector<HTMLMetaElement>('meta[name="mode"]')?.content
export const mode = meta === 'telegram' || meta === 'simulator' ? meta : 'demo'
export const uid = () => crypto.randomUUID()
export function buzz(type: 'step' | 'log' | 'rest') {
  try {
    const h = tg?.HapticFeedback
    if (type === 'step') h?.selectionChanged()
    if (type === 'log') h?.impactOccurred('medium')
    if (type === 'rest') {
      if (h) h.notificationOccurred('success')
      else navigator.vibrate?.(160)
    }
  } catch {
    /* Older clients do not expose haptics. */
  }
}
// Transient, server-owned state. Never import or persist a budget in the diary.
export const useRemaining = create<number | null>(() => null)
export async function api(path: string, body?: object, method = body ? 'POST' : 'GET') {
  const response = await fetch('/api/' + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-NextPin': '1',
      ...(mode === 'telegram' ? { Authorization: 'tma ' + (tg?.initData ?? '') } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    // Auto can spend 29 s in the cloud and up to 24 s in local inference.
    signal: AbortSignal.timeout(path === 'ai' ? 58000 : 12000),
    cache: 'no-store',
  })
  const remaining = response.headers.get('X-NextPin-AI-Remaining')
  if (remaining !== null && /^\d+$/.test(remaining) && Number.isSafeInteger(Number(remaining))) {
    useRemaining.setState(Number(remaining), true)
  }
  return response
}
const snapshot = z.object({ revision: z.number().int(), diary: diarySchema })
const ledgerSchema = z.object({
  base: snapshot,
  pending: z.array(z.object({ operationId: z.string(), action: actionSchema })),
})
let key = 'nextpin.v1.' + mode
type Status = 'loading' | 'ready' | 'offline' | 'conflict' | 'error' | 'deleted' | 'auth' | 'storage'
export const useJournal = create<{ diary: Diary; status: Status; count: number }>(() => ({
  diary: emptyDiary(),
  status: 'loading',
  count: 0,
}))
let ledger: Ledger | undefined
let syncing = false
let deleting = false
let conflict: Snapshot | undefined
// A retry keeps the original queued operation. A conflict resolved by discarding
// local changes must never fire its callback, even when the queue becomes empty.
const confirmations = new WeakMap<Pending, () => void>()

function read() {
  const raw = localStorage.getItem(key)
  return raw ? ledgerSchema.parse(JSON.parse(raw)) : undefined
}
function save(next: Ledger, status: Status = 'ready') {
  const diary = project(next)
  localStorage.setItem(key, JSON.stringify(next))
  ledger = next
  useJournal.setState({ diary, count: next.pending.length, status })
}
export function commit(input: Action, onConfirmed?: () => void) {
  if (!ledger || conflict || deleting) throw new Error('Сначала синхронизируйте дневник.')
  const action = actionSchema.parse(input)
  if (mode === 'demo') {
    const last = read() ?? ledger
    if (last.base.revision !== ledger.base.revision) {
      save(last)
      throw new Error('Дневник изменён в другой вкладке. Повторите действие.')
    }
    save({ base: { revision: ledger.base.revision + 1, diary: apply(ledger.base.diary, action) }, pending: [] })
    if (onConfirmed) queueMicrotask(onConfirmed)
  } else {
    const operation = { operationId: uid(), action }
    if (onConfirmed) confirmations.set(operation, onConfirmed)
    save({ ...ledger, pending: [...ledger.pending, operation] }, useJournal.getState().status)
    void sync()
  }
}
export async function sync() {
  if (mode === 'demo' || syncing || conflict || deleting || !ledger) return
  syncing = true
  try {
    do {
      const first = ledger.pending[0]
      const response = first
        ? await api('operation', { ...first, revision: ledger.base.revision })
        : await api('state?revision=' + ledger.base.revision)
      if (deleting) return
      if (response.status === 401) {
        useJournal.setState({ status: 'auth' })
        return
      }
      if (!first && response.status === 204) {
        if (useJournal.getState().status !== 'ready') useJournal.setState({ status: 'ready' })
        continue
      }
      if (!response.ok && response.status !== 409) {
        if ([400, 413, 422].includes(response.status)) {
          conflict = ledger.base
          useJournal.setState({ status: 'conflict' })
          return
        }
        throw new Error()
      }
      const remote = snapshot.parse(await response.json())
      // A new write may have arrived while the read was in flight. Send it
      // with its original revision before considering a rebase.
      if (!first && ledger.pending.length) continue
      const next = reconcile(ledger, remote, response.ok)
      if (!next) {
        conflict = remote
        useJournal.setState({ status: 'conflict' })
        return
      }
      save(next)
      const confirmed = first && response.ok && confirmations.get(first)
      if (confirmed) queueMicrotask(confirmed)
    } while (ledger.pending.length)
  } catch {
    useJournal.setState({ status: 'offline' })
  } finally {
    syncing = false
  }
}

export function useRemote() {
  if (!conflict) return
  save({ base: conflict, pending: [] })
  conflict = undefined
  void sync()
}
export async function erase() {
  if (!ledger || ledger.pending.length) throw new Error('Дождитесь синхронизации.')
  if (mode === 'demo') {
    save({ base: { revision: ledger.base.revision + 1, diary: seed() }, pending: [] })
    return
  }
  deleting = true
  try {
    const res = await api('profile', { revision: ledger.base.revision }, 'DELETE')
    if (res.status !== 204) throw new Error('Дневник изменился или нет связи. Обновите данные.')
    localStorage.removeItem(key)
    ledger = undefined
    useJournal.setState({ diary: emptyDiary(), status: 'deleted', count: 0 })
  } finally {
    deleting = false
  }
}
export async function boot() {
  let remote: Snapshot | undefined
  if (mode === 'telegram') {
    try {
      // Keep content gestures inside the app. Telegram's header still handles dismissal.
      if (tg?.isVersionAtLeast?.('7.7')) tg.disableVerticalSwipes?.()
      const background = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content
      if (background && tg?.isVersionAtLeast?.('6.9')) {
        tg.setHeaderColor?.(background)
        tg.setBackgroundColor?.(background)
        if (tg.isVersionAtLeast('7.10')) tg.setBottomBarColor?.(background)
      }
    } catch {
      /* Optional WebView controls must never block opening the diary. */
    }
    tg?.ready()
    tg?.expand()
    try {
      const r = await api('state')
      if (!r.ok) throw new Error()
      remote = snapshot.parse(await r.json())
      const user = z
        .object({ id: z.number().int() })
        .parse(JSON.parse(new URLSearchParams(tg!.initData).get('user') ?? ''))
      key = 'nextpin.v1.telegram.' + user.id
    } catch {
      useJournal.setState({ status: 'auth' })
      return
    }
  }
  try {
    const old = read()
    if (old?.pending.length || (old && !remote)) {
      try {
        save(old)
      } catch (error) {
        if (!(error instanceof ExerciseStoppedError)) throw error
        const diary = recoverLocalCopy(
          old.base.diary,
          old.pending.map((op) => op.action),
        )
        conflict = remote ?? old.base
        useJournal.setState({ diary, count: old.pending.length, status: 'conflict' })
      }
    } else if (remote) save({ base: remote, pending: [] })
    else if (mode === 'demo') save({ base: { revision: 1, diary: seed() }, pending: [] })
  } catch {
    useJournal.setState({ status: 'storage' })
    return
  }
  if (!ledger && !conflict) {
    try {
      const r = await api('state')
      if (!r.ok) throw new Error()
      save({ base: snapshot.parse(await r.json()), pending: [] })
    } catch {
      useJournal.setState({ status: 'error' })
      return
    }
  }
  if (mode !== 'demo') {
    void sync()
    window.addEventListener('online', sync)
    setInterval(
      () => {
        if (!document.hidden) void sync()
      },
      mode === 'simulator' ? 1800 : 10000,
    )
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void sync()
    })
  } else
    window.addEventListener('storage', (event) => {
      if (event.key === key && event.newValue) {
        ledger = read()
        if (ledger) useJournal.setState({ diary: project(ledger) })
      }
    })
}
