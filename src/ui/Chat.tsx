import { useEffect, useRef, useState } from 'react'
import { ArrowDown, LayoutGrid, Send } from 'lucide-react'
import './chat.css'
import { api, sync } from '@/client'
import { toast } from '@/components/liquid-glass/glass-toast'
import type { ChatReply } from '../../server/chat'

type Message = ChatReply & { user?: boolean }
const primary = /^(Записать|Записать подход|Ещё подход(?: · .*)?|Сохранить)$/

export function Chat() {
  const [messages, set] = useState<Message[]>([])
  const [pending, wait] = useState(false)
  const [failed, setFailed] = useState<string>()
  const [value, edit] = useState('')
  const sending = useRef(false)
  const feed = useRef<HTMLDivElement>(null)
  useEffect(() => {
    void send('/start')
  }, [])
  useEffect(() => {
    const container = feed.current
    const last = container?.querySelector<HTMLElement>('.bubble:last-child')
    if (container && last) {
      // A tall draft must start with the station and weight, even in a short window.
      container.scrollTop = Math.min(container.scrollHeight - container.clientHeight, last.offsetTop - 10)
    }
  }, [messages])
  async function send(text: string, callback?: string) {
    if (sending.current || !text.trim()) return
    sending.current = true
    wait(true)
    setFailed(undefined)
    const replace = callback?.startsWith('np:')
    const echo = !replace && text !== '/start'
    if (!callback) edit((current) => (current === text ? '' : current))
    if (echo) set((old) => [...old, { user: true, text: text.trim() }])
    try {
      const res = await api('chat', callback ? { callback } : { text })
      if (!res.ok) throw new Error()
      const reply: Message = await res.json()
      if (replace && reply.notice) toast(reply.notice)
      else set((old) => [...(replace ? old.slice(0, -1) : old), reply])
      if (callback) void sync()
    } catch {
      if (echo) set((old) => old.slice(0, -1))
      if (!callback) {
        setFailed(text)
      }
      toast.error('Не удалось отправить сообщение.')
    } finally {
      sending.current = false
      wait(false)
    }
  }
  return (
    <aside id="sim-chat" className="chat" tabIndex={-1} aria-label="Чат с локальным ботом">
      <div className="chat-heading row between">
        <h2 className="row">
          <img src="./pin.svg" width="30" alt="" />
          NextPin <small>локальный бот</small>
        </h2>
        <button
          className="to-mini-app row"
          onClick={() => {
            document.getElementById('mini-app')?.scrollIntoView({ block: 'start' })
            document.querySelector<HTMLElement>('.logo')?.focus({ preventScroll: true })
          }}
        >
          Mini App <ArrowDown size={16} />
        </button>
      </div>
      <div ref={feed} className="feed" role="log" aria-label="Сообщения" aria-busy={pending}>
        {messages.map((m, i) => {
          const rows = i === messages.length - 1 ? (m.rows ?? m.buttons?.map((b) => [b])) : undefined
          return (
            <div className={m.user ? 'bubble own' : 'bubble'} key={i}>
              <div className="chat-message">{m.text}</div>
              {rows && (
                <div className="chat-buttons" role="group" aria-label="Кнопки сообщения">
                  {rows.map((row, index) => (
                    <div className="chat-button-row" key={index}>
                      {row.map((button, column) => (
                        <button
                          key={column}
                          aria-disabled={pending}
                          className={primary.test(button.text) ? 'save-draft' : ''}
                          onClick={() => void send(button.text, button.callback)}
                        >
                          {button.text}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
      {pending && (
        <div role="status" className="sr-only">
          Отправка…
        </div>
      )}
      {failed && (
        <button className="chat-status" onClick={() => void send(failed)}>
          Повторить отправку «{failed.length > 36 ? failed.slice(0, 36) + '…' : failed}»
        </button>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault()
          void send(value)
        }}
      >
        <button
          type="button"
          className="chat-start"
          title="Кнопки бота"
          aria-label="Кнопки бота"
          disabled={pending}
          onClick={() => void send('/start')}
        >
          <LayoutGrid />
        </button>
        <textarea
          rows={2}
          maxLength={1000}
          placeholder="Сообщение"
          aria-label="Сообщение"
          value={value}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send(value)
            }
          }}
        />
        <button aria-label="Отправить" disabled={pending || !value.trim()}>
          <Send />
        </button>
      </form>
    </aside>
  )
}
