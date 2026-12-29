import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, CircleMinus } from 'lucide-react'
import { Popover, PopoverTitle, PopoverTrigger } from '@ui-sdk/react/popover'
import { toast } from '@/components/liquid-glass/glass-toast'
import type { Session, Station } from '@/model'
import { canRemoveExercise } from '@/state'
import { change } from './common'
import { Dropdown } from './Dropdown'
import './setup.css'
import './remove-exercise.css'

const label = 'Убрать из плана'
type Props = { session: Session; equipment: Station[]; station?: Station; onClose?: () => void }
type Request = { sessionId: string; stationId?: string }

export function RemoveExercise({ session, equipment, station, onClose }: Props) {
  const [request, setRequest] = useState<Request>()
  const cancel = useRef<HTMLButtonElement>(null)
  const candidates = station ? [station.id] : session.stationIds.filter((id) => canRemoveExercise(session, id))
  const selected = request?.stationId ? equipment.find((s) => s.id === request.stationId) : undefined
  const stale =
    request &&
    (session.id !== request.sessionId ||
      !candidates.length ||
      (request.stationId && !canRemoveExercise(session, request.stationId)))
  useLayoutEffect(() => {
    // A set logged from chat can invalidate a pending confirmation.
    if (stale) setRequest(undefined)
    else if (selected) cancel.current?.focus({ preventScroll: true })
  }, [stale, selected?.id])

  if (!candidates.length) return null
  function dismiss() {
    setRequest(undefined)
    onClose?.()
  }
  function confirm() {
    if (!request || !selected || stale) return
    change({ type: 'removeExercise', sessionId: request.sessionId, stationId: selected.id }, () => {
      dismiss()
      toast.success('Упражнение убрано из плана')
    })
  }
  return (
    <Popover
      presentation="popover"
      open={!!request && !stale}
      onOpenChange={(open) => setRequest(open ? { sessionId: session.id, stationId: station?.id } : undefined)}
    >
      <PopoverTrigger
        type="button"
        className={onClose ? 'text-btn remove-link' : 'remove-trigger'}
        aria-label={label}
        title={label}
        aria-description={station?.name}
      >
        {onClose ? label : <CircleMinus size={20} aria-hidden />}
      </PopoverTrigger>
      <Dropdown className="setup-panel remove-panel" align="end">
        <PopoverTitle>{label}</PopoverTitle>
        {request && (
          <>
            {selected ? (
              <div className="setup-form" aria-live="polite">
                <strong>Убрать «{selected.name}» из текущей тренировки?</strong>
                <p>Упражнение останется в зале и в ваших программах.</p>
              </div>
            ) : (
              <div className="setup-form">
                <p>Выберите упражнение без записанных подходов.</p>
                <div className="choices">
                  {candidates.map((id) => {
                    const exercise = equipment.find((s) => s.id === id)!
                    return (
                      <button key={id} type="button" onClick={() => setRequest({ ...request, stationId: id })}>
                        <span>{exercise.name}</span>
                        <ChevronRight size={16} aria-hidden />
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
            <div className="setup-actions">
              <button type="button" ref={cancel} onClick={dismiss}>
                Отмена
              </button>
              {selected && (
                <button type="button" onClick={confirm}>
                  Убрать
                </button>
              )}
            </div>
          </>
        )}
      </Dropdown>
    </Popover>
  )
}
