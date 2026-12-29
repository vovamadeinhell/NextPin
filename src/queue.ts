import { apply, active, type Action } from './state.ts'
import type { Diary, Snapshot } from './model.ts'

// SQLite starts a new profile in a random block. Crossing a block boundary
// requires explicit reconciliation even when a restored session reused an ID.
export const revisionStride = 2 ** 20

export type Pending = { operationId: string; action: Action }
export type Ledger = { base: Snapshot; pending: Pending[] }

export function project(ledger: Ledger): Diary {
  const seen = new Set<string>()
  return ledger.pending.reduce((diary, op) => {
    if (seen.has(op.operationId)) throw new Error('Повтор идентификатора операции.')
    seen.add(op.operationId)
    return apply(diary, op.action)
  }, ledger.base.diary)
}

function canRebase(previous: Diary, next: Ledger) {
  const original = active(previous)
  const current = active(next.base.diary)
  if (!original || !current || original.id !== current.id || original.startedAt !== current.startedAt) return false
  return next.pending.every(
    ({ action }) =>
      action.type === 'log' &&
      !action.setup &&
      !action.replace &&
      action.sessionId === current.id &&
      JSON.stringify(previous.stackProfiles?.[action.set.stationId]) ===
        JSON.stringify(next.base.diary.stackProfiles?.[action.set.stationId]) &&
      original.stationIds.includes(action.set.stationId) &&
      current.stationIds.includes(action.set.stationId),
  )
}

export function reconcile(ledger: Ledger, remote: Snapshot, accepted: boolean): Ledger | null {
  const { base, pending } = ledger
  const next = { base: remote, pending: accepted ? pending.slice(1) : pending }
  if (!next.pending.length) return next
  try {
    // A retry can acknowledge a lost reply AND return a later chat revision.
    // Check the whole remaining queue, including actions behind a safe append.
    const expectedRevision =
      pending[0].action.type === 'import'
        ? (Math.floor(base.revision / revisionStride) + 1) * revisionStride
        : base.revision + 1
    if (!accepted || remote.revision !== expectedRevision) {
      if (
        remote.revision <= base.revision ||
        Math.floor(remote.revision / revisionStride) !== Math.floor(base.revision / revisionStride)
      )
        return null
      const expected = accepted ? apply(base.diary, pending[0].action) : base.diary
      if (!canRebase(expected, next)) return null
    }
    project(next)
    return next
  } catch {
    return null
  }
}
