import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { parseSet } from '../src/domain/quickParse.ts'
import { weights } from '../src/domain/equipment.ts'
import { forSet, manualAllowed, roundedKg } from '../src/domain/stack.ts'
import type { Snapshot, Station } from '../src/model.ts'
import { active, bodyKg, stations, stoppedForPain } from '../src/state.ts'
import { explain, type ChatReply } from './chat.ts'
import { voiceChoices, voiceDraft, voiceNext, voiceRest, stoppedExercise } from './keyboard.ts'
import type { Journal } from './store.ts'
import { spokenCommand, spokenParts, spokenSet, type VoiceCommand } from './voice-parse.ts'
import { candidates, matchName } from './voice-match.ts'
import type { Completion } from './local-model.ts'

export const voiceSchema = z.object({
  file_id: z.string().min(1).max(512),
  duration: z.number().int().nonnegative(),
  file_size: z.number().int().nonnegative().optional(),
  mime_type: z.string().optional(),
})
export type Voice = z.infer<typeof voiceSchema>
const fileSchema = z.object({
  file_path: z
    .string()
    .max(512)
    .regex(/^(?:[\w-]+\/)*[\w-]+\.[a-zA-Z0-9]+$/),
  file_size: voiceSchema.shape.file_size,
})
const maxBytes = 2 * 1024 * 1024
const limit = 'Пришли одно голосовое до 30 секунд и 2 МБ.'
const example =
  'Скажи один подход, например «Сгибание ног лёжа, двенадцать с половиной килограммов на десять, разминка».'
const folder = () => resolve(process.env.TINYASR_DIR || 'output/tinyasr')
export function voiceAvailable() {
  return (
    process.env.TINYASR_ENABLED !== '0' &&
    ['tinyasr.wasm', 'silero_vad.onnx', 'en-ru-uk.tzf'].every((name) => existsSync(join(folder(), name)))
  )
}
export function voiceHint(voice: Voice): string | undefined {
  if (voice.duration > 30 || (voice.file_size ?? 0) > maxBytes) return limit
  if (voice.mime_type && !/^audio\/(ogg|opus)(?:;|$)/i.test(voice.mime_type))
    return 'Запиши голосовое через микрофон в Telegram. Нужен формат Ogg Opus.'
}

export async function downloadVoice(token: string, metadata: unknown, signal: AbortSignal): Promise<Buffer> {
  const file = fileSchema.parse(metadata)
  if ((file.file_size ?? 0) > maxBytes) throw Error('Voice note too large')
  const response = await fetch('https://api.telegram.org/file/bot' + token + '/' + file.file_path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    redirect: 'error',
  })
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    throw Error('Voice note unavailable')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw Error('Voice note too large')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  const bytes = Buffer.concat(chunks, size)
  if (bytes.toString('latin1', 0, 4) !== 'OggS') throw Error('Not an Ogg voice note')
  return bytes
}

// Keep untrusted audio decoding, model memory and synchronous WASM off the
// bot event loop. No tokens, URLs or application state enter the subprocess.
export function transcribeVoice(bytes: Buffer, signal: AbortSignal): Promise<string> {
  return new Promise((done, fail) => {
    if (signal.aborted || bytes.length > maxBytes) return fail(Error('Invalid voice note'))
    const child = execFile(
      process.execPath,
      ['--import', 'tsx', fileURLToPath(new URL('./tinyasr-worker.ts', import.meta.url)), '--ogg'],
      {
        env: { NODE_ENV: 'production', TINYASR_DIR: folder(), TSX_DISABLE_CACHE: '1' },
        signal,
        timeout: 25000,
        killSignal: 'SIGKILL',
        maxBuffer: 8192,
        encoding: 'utf8',
      },
      (err, stdout) => {
        if (err) fail(Error('Speech recognition failed'))
        else done(stdout.trim())
      },
    )
    child.stdin?.on('error', () => fail(Error('Audio input failed')))
    child.stdin?.end(bytes)
  })
}

export function voiceFallback(message: string): ChatReply {
  return { text: message, rows: [[{ text: 'Выбрать упражнение', callback: 'np:choose' }]] }
}

// Repeat and corrections always refer to a confirmed set, never to an unsaved
// draft or to a previous workout. The keyboard checks the revision again on tap.
function commandReply(
  db: Journal,
  user: number,
  snapshot: Snapshot,
  available: Station[],
  command: VoiceCommand,
): ChatReply {
  if (command.kind === 'unclear') return voiceFallback(command.hint)
  if (command.kind === 'next') return voiceNext(db, user, snapshot)
  if (command.kind === 'rest') return voiceRest(db, user, snapshot, command.seconds)
  const { diary } = snapshot
  const session = active(diary)
  const last = session?.sets.at(-1)
  if (!session || !last) return voiceFallback('В текущей тренировке ещё нет подходов. ' + example)
  const { stationId } = last
  const edit = command.kind === 'edit'
  if (!edit && stoppedForPain(session, stationId)) return stoppedExercise
  const configured = (edit ? stations(diary) : available).find((s) => s.id === stationId)
  if (!configured || (!edit && !session.stationIds.includes(stationId)))
    return voiceFallback('Последнего упражнения больше нет в плане. Выбери упражнение или назови его полностью.')

  const station = edit ? forSet(configured, last) : configured
  const body = edit ? last.bodyKg : bodyKg(diary)
  const kg = command.kind === 'delta' ? roundedKg(last.kg + command.kg) : edit ? (command.kg ?? last.kg) : last.kg
  const grid = weights(station, body)
  const manual = !grid.includes(kg)
  if (manual && !manualAllowed(station, kg, body))
    return voiceFallback(explain({ error: 'weight', value: kg, unit: 'кг', grid }, false))
  if (!edit && JSON.stringify(last.stackProfile) !== JSON.stringify(station.stackProfile))
    return voiceFallback('Шкала изменилась после прошлого подхода. Назови упражнение, вес и повторы заново.')
  if (edit && last.effort === 'pain' && command.effort && command.effort !== 'pain')
    return voiceFallback('В последнем подходе отмечен дискомфорт. Проверь усилие вручную через /status.')

  const repeat = command.kind === 'repeat'
  const reps = edit || command.kind === 'reps' ? (command.reps ?? last.reps) : last.reps
  const carried = edit || repeat ? last.effort : 'work'
  const effort = 'effort' in command ? (command.effort ?? carried) : carried
  const reply = voiceDraft(db, user, snapshot, {
    stationId,
    kg,
    reps,
    effort,
    ...(edit && { setId: last.id }),
    ...((edit || repeat) && last.warmup && { warmup: true }),
    ...(manual && { manualKg: kg }),
  })
  const hint = edit
    ? 'Проверь исправление последнего подхода.'
    : 'Новый подход по последнему записанному. Проверь значения.'
  const note = 'nearFailure' in command && command.nearFailure ? '\n«Почти до отказа» отмечено как рабочее усилие.' : ''
  return { ...reply, text: hint + note + '\n' + reply.text }
}

function inspectVoice(db: Journal, user: number, revision: number, raw: string) {
  if (!db.unchanged(user, revision))
    return {
      text: 'Тренировка изменилась во время распознавания. Проверь /status и повтори голосовое.',
      rows: [[{ text: 'К тренировке', callback: 'np:home' }]],
    }
  const text = raw
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text || text.length > 1000) return voiceFallback('Не удалось разобрать речь. ' + example)
  const snapshot = db.read(user)
  const { diary } = snapshot
  const available = stations(diary).filter((s) => !diary.hidden.includes(s.id))
  const heard = 'Распознано · «' + text + '»\n\n'
  const command = spokenCommand(text)
  if (command) {
    const reply = commandReply(db, user, snapshot, available, command)
    return { ...reply, text: heard + reply.text }
  }
  const line = spokenSet(text, available)
  if (!line) return { unclear: true, text, heard, available, diary }
  // Never route speech to the text command dispatcher or store the transcript.
  const parsed = parseSet(line, available, bodyKg(diary), (id) => stoppedForPain(active(diary), id))
  if ('error' in parsed) {
    if (parsed.error === 'stopped') return stoppedExercise
    return voiceFallback(heard + explain(parsed, false))
  }
  const { kg, manualWeight, stationId, reps, effort, warmup } = parsed.draft
  const reply = voiceDraft(db, user, snapshot, {
    kg,
    stationId,
    reps,
    effort,
    warmup,
    ...(manualWeight && { manualKg: kg }),
  })
  return { ...reply, text: heard + 'Проверь подход перед записью.\n' + reply.text }
}

function repeat(heard: string) {
  return voiceFallback(heard + 'Повтори название, вес и повторы для одного подхода. ' + example)
}

export function voiceReply(db: Journal, user: number, revision: number, raw: string): ChatReply {
  const result = inspectVoice(db, user, revision, raw)
  return 'unclear' in result ? repeat(result.heard) : result
}

export async function resolveVoice(
  db: Journal,
  user: number,
  revision: number,
  raw: string,
  complete?: Completion,
): Promise<ChatReply> {
  const result = inspectVoice(db, user, revision, raw)
  if (!('unclear' in result)) return result
  const { text, heard, available, diary } = result
  const parts = spokenParts(text)
  if (!parts) return repeat(heard)
  // A precise match to an unavailable or blocked exercise must not silently
  // turn into its nearest neighbour. Never guess missing numbers or effort.
  const all = stations(diary)
  if (spokenSet(text, all)) return repeat(heard)
  const ranked = candidates(parts.name, all)
  const closest = ranked[0]?.station
  if (!closest || !available.some((s) => s.id === closest.id)) return repeat(heard)
  if (stoppedForPain(active(diary), closest.id)) return stoppedExercise
  const options = ranked.flatMap(({ station }) => {
    if (!available.some((s) => s.id === station.id)) return []
    const parsed = parseSet(station.name + ' ' + parts.suffix, [station], bodyKg(diary), (id) =>
      stoppedForPain(active(diary), id),
    )
    if ('error' in parsed) return []
    const { kg, manualWeight, stationId, reps, effort, warmup } = parsed.draft
    return [
      { name: station.name, draft: { kg, stationId, reps, effort, warmup, ...(manualWeight && { manualKg: kg }) } },
    ]
  })
  if (!options.length || options[0].draft.stationId !== closest.id) return repeat(heard)
  const index = complete
    ? await matchName(
        parts.name,
        options.map((o) => o.name),
        complete,
      ).catch(() => -1)
    : -1
  if (!db.unchanged(user, revision)) return voiceReply(db, user, revision, raw)
  if (index > 0) options.unshift(...options.splice(index, 1))
  const note = index >= 0 ? 'Qwen предполагает «' + options[0].name + '». ' : ''
  return voiceChoices(
    db,
    user,
    revision,
    heard + note + 'Уточни упражнение. Затем проверь подход перед записью.',
    options,
  )
}
