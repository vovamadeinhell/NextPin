import { type ReactNode, useEffect, useState } from 'react'
import {
  GlassDialog,
  GlassDialogTrigger,
  GlassDialogContent,
  GlassDialogTitle,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogClose,
} from '@/components/liquid-glass/glass-dialog'
import { toast } from '@/components/liquid-glass/glass-toast'
import { commit } from '@/client'
import type { Action } from '@/state'
import type { EquipmentType } from '@/model'

export const touchDevice = navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches

export const typeNames: Record<EquipmentType, string> = {
  stack: 'Блочный тренажёр',
  plate_loaded: 'Рычажный тренажёр',
  barbell: 'Штанга',
  smith: 'Машина Смита',
  dumbbell: 'Гантели',
  cable: 'Кроссовер',
  bodyweight_assisted: 'Противовес',
  bodyweight_plus: 'Свой вес и отягощение',
}
export function report(e: unknown) {
  toast.error(
    e instanceof Error && e.message.length < 110
      ? e.message
      : 'Не удалось сохранить данные. Проверьте ввод и свободное место.',
  )
}
export function change(action: Action, after?: () => void) {
  try {
    commit(action)
    after?.()
    return true
  } catch (e) {
    report(e)
    return false
  }
}
export function useClock() {
  const [now, set] = useState(Date.now)
  useEffect(() => {
    const tick = () => set(Date.now())
    const timer = setInterval(tick, 500)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  return now
}
export const fmt = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 })
export const date = (at: number) => new Date(at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })
export const duration = (seconds: number) =>
  [...(seconds >= 3600 ? [Math.floor(seconds / 3600)] : []), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
export function Confirm({
  children,
  title,
  message,
  verb,
  run,
  disabled = false,
}: {
  children: ReactNode
  title: string
  message: string
  verb: string
  run: () => unknown
  disabled?: boolean
}) {
  return (
    <GlassDialog alert>
      <GlassDialogTrigger asChild disabled={disabled}>
        {children}
      </GlassDialogTrigger>
      <GlassDialogContent>
        <GlassDialogTitle>{title}</GlassDialogTitle>
        <GlassDialogDescription>{message}</GlassDialogDescription>
        <GlassDialogFooter>
          <GlassDialogClose>Отмена</GlassDialogClose>
          <GlassDialogClose
            className="confirm-primary"
            variant="solid"
            action={async () => {
              try {
                await run()
              } catch (error) {
                report(error)
              }
            }}
          >
            {verb}
          </GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  )
}
