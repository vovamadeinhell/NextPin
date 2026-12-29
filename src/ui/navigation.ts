import { create } from 'zustand'
import type { Effort, Program } from '@/model'

export type Page = 'workout' | 'gym' | 'muscles' | 'diary' | 'settings'
type Draft = { kg: number; reps: number; effort: Effort; warmup?: boolean; manualWeight?: boolean }
export type ProgramDraft = { value: Program; original?: Program }
type Navigation = {
  page: Page
  stationId: string
  drafts: Record<string, Draft>
  restUntil: number
  stay?: boolean
  library?: string
  programDraft?: ProgramDraft
}
export const useNav = create<Navigation>(() => ({ page: 'workout', stationId: '', drafts: {}, restUntil: 0 }))
export function go(page: Page, stationId = useNav.getState().stationId) {
  const previous = useNav.getState()
  const samePage = page === previous.page
  const settingsOverlay = page === 'settings' || (previous.page === 'settings' && page === 'gym')
  useNav.setState({
    page,
    stationId,
    ...(stationId !== previous.stationId && { stay: true }),
    library: settingsOverlay ? previous.library : undefined,
  })
  // Other sections are aligned after React has laid out the destination and its dock.
  if (samePage) document.getElementById('mini-app')?.scrollIntoView({ block: 'start', behavior: 'instant' })
}
export function openPrograms(selected = '') {
  useNav.setState({ page: 'gym', library: selected })
  document.getElementById('mini-app')?.scrollIntoView({ block: 'start', behavior: 'instant' })
}
export function edit(id: string, draft: Draft) {
  useNav.setState((state) => ({ drafts: { ...state.drafts, [id]: draft }, stay: true }))
}
export function clearDraft(id: string) {
  const drafts = { ...useNav.getState().drafts }
  delete drafts[id]
  useNav.setState({ drafts })
}
export function resetNav(keepProgramDraft = false) {
  useNav.setState({
    stationId: '',
    drafts: {},
    restUntil: 0,
    programDraft: keepProgramDraft ? useNav.getState().programDraft : undefined,
  })
  go('workout', '')
}
