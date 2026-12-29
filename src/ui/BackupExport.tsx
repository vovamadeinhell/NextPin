import { useEffect, useRef, useState } from 'react'
import { encode } from '@/backup'
import { mode } from '@/client'
import type { Diary } from '@/model'

type SaveWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>
}
type Backup = { file: File; text: string }
type Result = { message: string; backup?: Backup; manual?: boolean }

function requestDownload(file: File) {
  const link = document.createElement('a')
  if (!('download' in link)) throw Error()
  link.download = file.name
  link.href = URL.createObjectURL(file)
  try {
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
  }
}

function canShare(file: File) {
  try {
    return typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })
  } catch {
    return false
  }
}

const cancelled = (error: unknown) => error instanceof DOMException && error.name === 'AbortError'

export function useBackupExport(diary: Diary) {
  const [result, show] = useState<Result>()
  const [busy, wait] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest' })
  }, [result])

  async function save(format: 'json' | 'csv') {
    const text = encode(diary, format)
    const name = 'nextpin-' + new Date().toISOString().slice(0, 10) + '.' + format
    const file = new File([text], name, { type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json' })
    const backup = { file, text }
    const host = window as SaveWindow
    if (mode === 'telegram' && host.showSaveFilePicker) {
      show(undefined)
      wait(true)
      let output: FileSystemWritableFileStream | undefined
      try {
        const handle = await host.showSaveFilePicker({ suggestedName: name })
        output = await handle.createWritable()
        await output.write(file)
        await output.close()
        show({ message: 'Файл сохранён · ' + handle.name })
      } catch (error) {
        await output?.abort().catch(() => {})
        show({ backup, message: cancelled(error) ? 'Сохранение отменено.' : 'Не удалось сохранить файл.' })
      } finally {
        wait(false)
      }
      return
    }
    // WebViews may silently ignore a blob download. A click is not proof of a saved file.
    try {
      requestDownload(file)
      show({ backup, message: 'Проверьте «Загрузки». Если файла нет, выберите другой способ ниже.' })
    } catch {
      show({ backup, message: 'Не удалось начать скачивание. Выберите другой способ ниже.' })
    }
  }

  async function share(backup: Backup) {
    wait(true)
    try {
      await navigator.share({ files: [backup.file] })
      show({ backup, message: 'Проверьте файл в выбранном приложении.' })
    } catch (error) {
      show({ backup, message: cancelled(error) ? 'Действие отменено.' : 'Не удалось открыть системное меню.' })
    } finally {
      wait(false)
    }
  }

  async function copy(backup: Backup) {
    wait(true)
    try {
      await navigator.clipboard.writeText(backup.text)
      show({
        backup,
        message: 'Текст скопирован. Вставьте его в обычный текстовый файл и сохраните с указанным именем.',
      })
    } catch {
      show({ backup, manual: true, message: 'Скопируйте текст вручную и сохраните с указанным именем.' })
    } finally {
      wait(false)
    }
  }

  const backup = result?.backup
  const feedback = result && (
    <div className="export-result" ref={panel}>
      <p role="status">
        {backup && <strong>{backup.file.name}</strong>}
        {result.message}
      </p>
      {backup && (
        <div className="row wrap">
          {canShare(backup.file) && (
            <button type="button" className="text-btn" disabled={busy} onClick={() => share(backup)}>
              Системное меню…
            </button>
          )}
          <button type="button" className="text-btn" disabled={busy} onClick={() => copy(backup)}>
            Скопировать текст
          </button>
          <button type="button" className="text-btn" disabled={busy} onClick={() => show(undefined)}>
            Скрыть
          </button>
        </div>
      )}
      {backup && result.manual && (
        <label className="field">
          Текст копии
          <textarea
            readOnly
            autoFocus
            rows={3}
            spellCheck={false}
            value={backup.text}
            onFocus={(e) => e.target.select()}
          />
        </label>
      )}
    </div>
  )
  return { save, busy, feedback }
}
