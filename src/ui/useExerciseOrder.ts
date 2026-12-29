import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'

// Keep pointer capture on the handle and don't reorder the DOM until release.
// Only the handle disables touch scrolling, so swiping anywhere else still scrolls the list.
export function useExerciseOrder(move: (from: number, to: number) => void) {
  const cancel = useRef<() => void>(undefined)
  useEffect(() => () => cancel.current?.(), [])
  return (event: ReactPointerEvent<HTMLButtonElement>, from: number) => {
    if (!event.isPrimary || event.button !== 0 || cancel.current) return
    const handle = event.currentTarget
    const list = handle.closest('ol')
    const viewport = handle.closest<HTMLElement>('.app-scroll')
    if (!list || !viewport || list.children.length < 2) return
    const rows = Array.from(list.children) as HTMLElement[]
    const source = rows[from]
    const boxes = rows.map((row) => row.getBoundingClientRect())
    // Aim at the other handles, even when one exercise has its editor expanded.
    const handles = rows.map((row) => row.querySelector('.program-grip')!.getBoundingClientRect())
    const origin = event.clientY
    const top = viewport.scrollTop
    const pointer = event.pointerId
    let y = origin
    let to = from
    let frame = 0
    let dragging = false
    handle.setPointerCapture(pointer)

    function paint() {
      const marker = y + viewport!.scrollTop - top
      // A translated row outside the list must not grow the page while scrolling at its edge.
      const offset = Math.max(
        boxes[0].top - boxes[from].top,
        Math.min(marker - origin, boxes[boxes.length - 1].bottom - boxes[from].bottom),
      )
      source.style.transform = 'translate3d(0,' + offset + 'px,0)'
      let index = from
      while (index > 0 && marker < handles[index - 1].bottom - 12) index--
      while (index < boxes.length - 1 && marker > handles[index + 1].top + 12) index++
      if (index === to) return
      to = index
      rows.forEach((row, i) => {
        if (i === from) return
        const shift = i > from && i <= to ? -1 : i < from && i >= to ? 1 : 0
        row.style.transform = shift ? 'translate3d(0,' + shift * boxes[from].height + 'px,0)' : ''
      })
    }
    function tick() {
      frame = 0
      const rect = viewport!.getBoundingClientRect()
      const edge = y > rect.bottom - 48 ? y - rect.bottom + 48 : y < rect.top + 48 ? y - rect.top - 48 : 0
      const before = viewport!.scrollTop
      if (edge) viewport!.scrollTop += Math.sign(edge) * Math.min(14, Math.ceil(Math.abs(edge) / 4))
      paint()
      if (viewport!.scrollTop !== before) frame = requestAnimationFrame(tick)
    }
    function track(e: PointerEvent) {
      if (e.pointerId !== pointer) return
      y = e.clientY
      if (!dragging) {
        if (Math.abs(y - origin) < 4) return
        dragging = true
        source.dataset.lifted = ''
        list!.dataset.dragging = ''
      }
      if (!frame) frame = requestAnimationFrame(tick)
    }
    function end(e: PointerEvent) {
      if (e.pointerId !== pointer) return
      const drop = e.type === 'pointerup' && dragging
      if (drop) {
        y = e.clientY
        paint()
      }
      cleanup()
      if (drop && from !== to) move(from, to)
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') cleanup()
    }
    function cleanup() {
      cancelAnimationFrame(frame)
      handle.removeEventListener('pointermove', track)
      handle.removeEventListener('pointerup', end)
      handle.removeEventListener('pointercancel', end)
      handle.removeEventListener('lostpointercapture', end)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('resize', cleanup)
      window.removeEventListener('blur', cleanup)
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer)
      delete list!.dataset.dragging
      delete source.dataset.lifted
      rows.forEach((row) => {
        row.style.transform = ''
      })
      cancel.current = undefined
    }
    cancel.current = cleanup
    handle.addEventListener('pointermove', track)
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
    handle.addEventListener('lostpointercapture', end)
    document.addEventListener('keydown', escape)
    window.addEventListener('resize', cleanup)
    window.addEventListener('blur', cleanup)
  }
}
