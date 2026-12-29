import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Check, Search } from 'lucide-react'
import { stationKey } from '@/domain/stationNames'
import './option-list.css'

export type Option = { value: string; label: string; keywords?: string[] }

type Props = {
  id: string
  label: string
  options: readonly Option[]
  value: string
  onChoose: (value: string) => void
  search?: string
  numeric?: boolean
}

// Index names once while typing. The gym and all exercise pickers give an
// exact alias priority over a longer name such as «Брусья с противовесом».
export function useOptionSearch<T extends Option>(options: readonly T[], query: string, searchable = true) {
  const index = useMemo(
    () => (searchable ? options.map((item) => [item.label, ...(item.keywords ?? [])].map(stationKey)) : []),
    [options, searchable],
  )
  return useMemo(() => {
    const key = stationKey(query)
    if (!key || !searchable) return { items: options, exactCount: 0 }
    const terms = key.split(' ')
    const exact: T[] = []
    const partial: T[] = []
    index.forEach((names, i) => {
      if (names.includes(key)) exact.push(options[i])
      else if (terms.every((term) => names.some((name) => name.includes(term)))) partial.push(options[i])
    })
    return { items: [...exact, ...partial], exactCount: exact.length }
  }, [index, options, query, searchable])
}

const rowHeight = 44
const block = 16
const blockAt = (offset: number) => Math.max(0, Math.floor(offset / (block * rowHeight)))

export function OptionList({ id, label, options, value, onChoose, search, numeric }: Props) {
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const typed = useRef({ text: '', time: 0 })
  const [query, filter] = useState('')
  const [cursor, move] = useState<string | null>(null)
  const { items } = useOptionSearch(options, query, !!search)

  const highlighted = cursor ?? (query.trim() ? undefined : value)
  const active =
    highlighted === undefined
      ? 0
      : Math.max(
          0,
          items.findIndex((item) => item.value === highlighted),
        )
  // A custom stack can have thousands of stops. Keep spare blocks on both
  // sides of the viewport so inertial scrolling rarely needs a React update.
  const virtual = numeric && items.length > 100
  const [firstBlock, setBlock] = useState(() => blockAt(active * rowHeight))
  const start = virtual ? Math.max(0, (firstBlock - 1) * block) : 0
  const end = virtual ? Math.min(items.length, (firstBlock + 3) * block) : items.length
  const activeId = active >= start && active < end ? id + '-' + active : undefined

  useLayoutEffect(() => {
    const box = list.current
    if (!box || !items.length) return
    const reveal = () => {
      const row = box.children[active] as HTMLElement
      const top = virtual ? active * rowHeight : row.offsetTop
      const height = virtual ? rowHeight : row.offsetHeight
      const space = Math.max(0, box.clientHeight - height)
      // Only scroll the list. scrollIntoView would also move the workout.
      if (cursor === null) box.scrollTop = top - space / 2
      else if (top < box.scrollTop) box.scrollTop = top
      else if (top > box.scrollTop + space) box.scrollTop = top - space
      if (virtual) setBlock(blockAt(box.scrollTop))
    }
    // The SDK resolves the available room after mounting, and it can change
    // again when the keyboard opens or the phone rotates.
    const size = new ResizeObserver(reveal)
    size.observe(box)
    return () => size.disconnect()
  }, [active, cursor, query, items.length, virtual])

  function updateSearch(text: string) {
    filter(text)
    move(null)
  }

  function keyDown(event: KeyboardEvent) {
    if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return
    const { key } = event
    const editing = event.target === input.current
    if (key === 'Enter' || (!editing && key === ' ')) {
      event.preventDefault()
      if (items[active]) onChoose(items[active].value)
      return
    }
    if (editing && key !== 'ArrowDown' && key !== 'ArrowUp') return
    if (key === 'Home' || key === 'End' || key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault()
      if (!items.length) return
      const index = key === 'Home' ? 0 : key === 'End' ? items.length - 1 : active + (key === 'ArrowDown' ? 1 : -1)
      move(items[Math.max(0, Math.min(items.length - 1, index))].value)
    } else if (numeric && /^[0-9.,]$/.test(key)) {
      event.preventDefault()
      const time = performance.now()
      const text = (time - typed.current.time < 900 ? typed.current.text : '') + key.replace(',', '.')
      typed.current = { text, time }
      const match = items.find((item) => item.value === text) ?? items.find((item) => item.value.startsWith(text))
      if (match) move(match.value)
    } else if (input.current && key.length === 1) {
      event.preventDefault()
      input.current.focus({ preventScroll: true })
      updateSearch(query + key)
    }
  }

  return (
    <div className="option-list" onKeyDown={keyDown}>
      {search && (
        <div className="option-search">
          <Search size={17} aria-hidden />
          <input
            ref={input}
            type="search"
            placeholder={search}
            aria-label={search}
            aria-controls={id}
            aria-activedescendant={activeId}
            autoComplete="off"
            value={query}
            onChange={(event) => updateSearch(event.target.value)}
          />
        </div>
      )}
      <div
        ref={list}
        id={id}
        role="listbox"
        aria-label={label}
        aria-activedescendant={activeId}
        tabIndex={0}
        onScroll={virtual ? (event) => setBlock(blockAt(event.currentTarget.scrollTop)) : undefined}
      >
        {virtual && <div aria-hidden style={{ height: start * rowHeight }} />}
        {items.slice(start, end).map((item, i) => (
          <div
            key={item.value}
            id={id + '-' + (start + i)}
            role="option"
            aria-selected={item.value === value}
            aria-setsize={items.length}
            aria-posinset={start + i + 1}
            data-active={start + i === active || undefined}
            style={virtual ? { height: rowHeight } : undefined}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              move(item.value)
              onChoose(item.value)
            }}
          >
            <span>{item.label}</span>
            {item.value === value && <Check size={18} aria-hidden />}
          </div>
        ))}
        {virtual && <div aria-hidden style={{ height: (items.length - end) * rowHeight }} />}
      </div>
      {!items.length && (
        <div role="status" className="muted">
          Совпадений нет
        </div>
      )}
    </div>
  )
}
