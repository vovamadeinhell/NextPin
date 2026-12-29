import { useRef, useState } from 'react'
import { Bell, Download, Send, Upload, Archive, RotateCcw, UserRound, MessageCircle, Check } from 'lucide-react'
import './settings.css'
import { GlassButton } from '@/components/liquid-glass'
import { Switch } from '@/components/liquid-glass/controls/Switch'
import { toast } from '@/components/liquid-glass/glass-toast'
import { decode } from '@/backup'
import { api, commit, erase, mode, useJournal, useRemaining, useRemote } from '@/client'
import { validateDiary } from '@/state'
import { aiModelSchema, type Diary } from '@/model'
import { Confirm, change, date } from './common'
import { Picker } from './Dropdown'
import {
  answerSource,
  askAssistant,
  assistantMode,
  assistantName,
  canAnalyze,
  disclosure,
  hasFallback,
  sourceChanges,
} from '@/assistant'
import { resetNav } from './navigation'
import { useBackupExport } from './BackupExport'

export function Conflict() {
  const diary = useJournal((n) => n.diary)
  const backup = useBackupExport(diary)
  return (
    <aside className="panel stack conflict" role="alert">
      <h2>Нужно сверить записи дневника</h2>
      <p>Не удалось объединить данные автоматически. Сохраните локальную копию, прежде чем загрузить версию сервера.</p>
      <div className="row wrap">
        <GlassButton disabled={backup.busy} onClick={() => backup.save('json')}>
          Скачать копию
        </GlassButton>
        <Confirm
          title="Загрузить версию сервера?"
          message="Несинхронизированные изменения будут удалены с устройства."
          verb="Загрузить"
          run={() => {
            useRemote()
            resetNav()
          }}
        >
          <button className="text-btn">Принять версию сервера</button>
        </Confirm>
      </div>
      {backup.feedback}
    </aside>
  )
}
function Assistant({ diary: d }: { diary: Diary }) {
  const count = useJournal((n) => n.count)
  const remaining = useRemaining()
  const model = d.aiModel ?? 'auto'
  const { local, exhausted, problem, notice } = assistantMode(remaining, model)
  const hasHistory = d.sessions.some((session) => session.endedAt && session.sets.length)
  const unavailable = !canAnalyze
  const [pending, setPending] = useState(false)
  const [text, set] = useState('')
  const [result, display] = useState<{ diary: Diary; sources: string[]; message: string }>()
  const message =
    result && result.diary.aiModel === d.aiModel && !result.sources.some(sourceChanges(result.diary, d))
      ? result.message
      : ''
  async function ask() {
    setPending(true)
    try {
      const result = await askAssistant({ text: text.trim(), ...(local && { localOnly: true }) })
      const sources = d.sessions
        .filter((s) => result.sourceSessionIds.includes(s.id))
        .map((s) => s.name + ' ' + date(s.startedAt))
      display({
        diary: d,
        sources: result.sourceSessionIds,
        message: result.answer + '\n\nОтвет от ' + answerSource(result) + ' · По записям за ' + sources.join(', '),
      })
    } catch (error) {
      display({ diary: d, sources: [], message: error instanceof Error ? error.message : 'Не удалось получить ответ.' })
    } finally {
      setPending(false)
    }
  }
  return (
    <section className="panel stack">
      <h2>
        <MessageCircle />
        {hasFallback || model === 'qwen' ? 'Анализ дневника' : assistantName}
      </h2>
      {canAnalyze && (
        <fieldset className="model-choice" disabled={pending}>
          <span>Модель ИИ</span>
          <Picker
            label="Модель ИИ"
            value={model}
            align="end"
            options={[
              { value: 'auto', label: 'Авто' },
              { value: 'gigachat', label: assistantName },
              ...(hasFallback || model === 'qwen' ? [{ value: 'qwen', label: 'Qwen' }] : []),
            ]}
            onChange={(value) => {
              if (value !== model)
                change({ type: 'aiModel', value: aiModelSchema.parse(value) }, () => display(undefined))
            }}
          />
        </fieldset>
      )}
      {canAnalyze && !hasFallback && model !== 'qwen' && (
        <p className="muted">Qwen сейчас недоступна на сервере бота.</p>
      )}
      <p className="muted">{disclosure(model)} ИИ может ошибаться.</p>
      <Switch
        theme="dark"
        checked={d.aiConsent}
        label={model === 'qwen' ? 'Разрешаю анализ дневника' : 'Разрешаю передачу этих данных'}
        disabled={pending || (unavailable && !d.aiConsent)}
        color="#9774f8"
        onChange={(value) => {
          change({ type: 'consent', value })
          display(undefined)
        }}
      />
      {unavailable && <p role="status">Ассистент отключён. Вы можете отозвать согласие.</p>}
      {d.aiConsent && !unavailable && !hasHistory && (
        <p role="status">Чтобы задать вопрос по дневнику, завершите хотя бы одну тренировку с подходами.</p>
      )}
      {!unavailable && (problem || notice || remaining !== null) && (
        <p className="muted" role="status">
          {problem ?? notice ?? 'Осталось запросов сегодня · ' + remaining}
        </p>
      )}
      {d.aiConsent && !unavailable && hasHistory && !exhausted && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            void ask()
          }}
        >
          <label className="field">
            Вопрос по дневнику или заметка
            <textarea required maxLength={1500} rows={4} value={text} onChange={(e) => set(e.target.value)} />
          </label>
          <GlassButton type="submit" icon={<Send />} disabled={!!count || pending || !text.trim()}>
            {pending ? 'Анализ…' : local ? 'Спросить Qwen' : 'Отправить'}
          </GlassButton>
        </form>
      )}
      {d.aiConsent && !unavailable && hasHistory && (
        <p className="whitespace-pre-wrap empty:hidden" role="status">
          {count ? 'Дождитесь синхронизации дневника.' : message === problem ? '' : message}
        </p>
      )}
    </section>
  )
}
const copyLabels = { finish: 'После тренировки', daily: 'За день', import: 'До импорта', deleteSession: 'До удаления' }
type Copy = { id: number; created: number; kind: keyof typeof copyLabels }
function Copies({ preview }: { preview: (d: Diary, name: string) => void }) {
  const [list, set] = useState<Copy[]>()
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  async function load(item?: Copy) {
    warn('')
    wait(true)
    try {
      const response = await api(item ? 'backups?id=' + item.id : 'backups')
      if (!response.ok) throw Error()
      const data = await response.json()
      if (item) {
        preview(validateDiary(data), 'Автокопия · ' + new Date(item.created).toLocaleString('ru-RU'))
        set(undefined)
      } else set(data)
    } catch {
      warn('Не удалось загрузить копии. Проверьте соединение и повторите.')
    } finally {
      wait(false)
    }
  }
  return (
    <div className="copy-list">
      <button
        className="text-btn"
        aria-expanded={!!list}
        disabled={busy}
        onClick={() => (list ? set(undefined) : void load())}
      >
        {busy ? 'Загрузка…' : list ? 'Скрыть автокопии' : 'Открыть автокопии'}
      </button>
      <small>Сервер хранит до 7 версий в базе дневника. Скачайте JSON для хранения отдельно от сервера.</small>
      {error && <p role="alert">{error}</p>}
      {list?.length === 0 && <p>Здесь появится копия после завершения тренировки.</p>}
      {list?.map((item) => (
        <button type="button" key={item.id} disabled={busy} className="text-btn" onClick={() => void load(item)}>
          {copyLabels[item.kind]} · {new Date(item.created).toLocaleString('ru-RU')}
        </button>
      ))}
    </div>
  )
}
export default function Settings({ diary: d }: { diary: Diary }) {
  const backup = useBackupExport(d)
  const [incoming, choose] = useState<Diary>()
  const [filename, setFilename] = useState('')
  const [fileError, setFileError] = useState('')
  const fileRequest = useRef(0)
  const count = useJournal((n) => n.count)
  return (
    <div className="settings stack">
      {mode !== 'demo' && (
        <section className="panel stack">
          <h2>
            <Bell />
            Отдых между подходами
          </h2>
          <Switch
            theme="dark"
            color="#9774f8"
            label="Напоминать в Telegram"
            checked={!!d.restNotifications}
            onChange={(value) => change({ type: 'restNotifications', value })}
          />
          <p className="muted">
            {mode === 'simulator'
              ? 'В симуляторе сообщения не отправляются.'
              : 'Начиная со следующего подхода бот пришлёт в личный чат сообщение об окончании отдыха, даже если приложение свёрнуто. Для отмены пропустите отдых до окончания таймера.'}
          </p>
        </section>
      )}
      {mode === 'telegram' && (canAnalyze || d.aiConsent) && <Assistant diary={d} />}
      {mode === 'telegram' && (
        <section className="panel stack">
          <h2>
            <MessageCircle />
            Итоги недели
          </h2>
          <Switch
            theme="dark"
            color="#9774f8"
            label="Отчёт за неделю в Telegram"
            checked={!!d.weeklyReport}
            onChange={(value) => change({ type: 'weeklyReport', value })}
          />
          <p className="muted">
            По понедельникам в 09:00 мск бот пришлёт в личный чат объём по мышцам, тоннаж и сравнение с прошлой неделей.
            Запросы ИИ не расходуются.
          </p>
        </section>
      )}
      <section className="panel stack">
        <h2>
          <Archive />
          Копия дневника
        </h2>
        <p className="muted">
          {mode === 'demo' ? 'Демо хранится в этом браузере.' : 'Скопируйте данные на устройство.'} В копию входят
          программы, подходы, замеры, посадка и настройки зала.
        </p>
        <div className="export-options">
          {(['json', 'csv'] as const).map((f) => (
            <GlassButton
              key={f}
              icon={<Download />}
              iconPosition="start"
              disabled={backup.busy}
              onClick={() => backup.save(f)}
            >
              {f.toUpperCase()}
            </GlassButton>
          ))}
        </div>
        {backup.feedback}
        <div className="backup-import">
          {mode !== 'demo' && (
            <Copies
              preview={(copy, name) => {
                fileRequest.current++
                choose(copy)
                setFilename(name)
                setFileError('')
              }}
            />
          )}
          <h3>Импорт копии NextPin</h3>
          <label className="backup-file">
            {incoming ? <Check size={20} /> : <Upload size={20} />}
            <span>
              {filename || 'Выбрать файл'}
              <small>
                {incoming
                  ? 'Тренировок — ' +
                    incoming.sessions.length +
                    ' · Замеров — ' +
                    incoming.measurements.length +
                    ' · Программ — ' +
                    (incoming.programs?.length ?? 0)
                  : 'JSON или CSV до 16 МБ'}
              </small>
            </span>
            <input
              type="file"
              aria-label="Импорт копии NextPin"
              accept=".json,.csv"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                if (!file) return
                e.target.value = ''
                const request = ++fileRequest.current
                setFilename(file.name)
                setFileError('')
                choose(undefined)
                if (file.size > 16 * 1024 * 1024) return setFileError('Файл больше 16 МБ. Выберите другую копию.')
                try {
                  const content = await file.text()
                  if (request === fileRequest.current) choose(decode(content))
                } catch {
                  if (request === fileRequest.current)
                    setFileError('Не удалось прочитать копию. Выберите JSON или CSV, выгруженный из NextPin.')
                }
              }}
            />
          </label>
          {fileError && (
            <p role="alert" className="warning">
              {fileError}
            </p>
          )}
          {incoming && (
            <Confirm
              title="Заменить дневник?"
              message={
                'Тренировок в копии — ' +
                incoming.sessions.length +
                '. Личных программ — ' +
                (incoming.programs?.length ?? 0) +
                '. Текущие данные будут удалены. Уведомления и согласие на ИИ отключатся.'
              }
              verb="Импортировать"
              disabled={!!count}
              run={() => {
                commit({ type: 'import', diary: incoming }, () => toast.success('Копия импортирована'))
                resetNav()
              }}
            >
              <button className="text-btn">Импортировать копию</button>
            </Confirm>
          )}
        </div>
        {count > 0 && (
          <p className="muted" role="status">
            Импорт и удаление доступны после синхронизации.
          </p>
        )}
      </section>
      <section className="panel stack">
        <h2>
          {mode === 'demo' ? (
            <>
              <RotateCcw />
              Демонстрационные данные
            </>
          ) : (
            <>
              <UserRound />
              Профиль
            </>
          )}
        </h2>
        <p className="muted">
          {mode === 'demo'
            ? 'Верните начальную историю из 28 тренировок и незавершённую тренировку верха тела.'
            : 'Удаление затронет историю, автокопии и настройки. Скачанные ранее копии останутся у вас.'}
        </p>
        <Confirm
          title={mode === 'demo' ? 'Сбросить демо?' : 'Удалить профиль?'}
          message="Текущие записи будут потеряны. Отменить это действие нельзя."
          verb={mode === 'demo' ? 'Сбросить' : 'Удалить'}
          disabled={!!count}
          run={async () => {
            await erase()
            resetNav()
          }}
        >
          <button className="text-btn danger">{mode === 'demo' ? 'Сбросить демо' : 'Удалить профиль'}</button>
        </Confirm>
      </section>
    </div>
  )
}
