import { create } from 'zustand'
import { assistantErrors, type AssistantCode } from './assistantErrors'
import { api, mode, useJournal, useRemaining } from './client'
import type { AiModel, Diary, Program } from './model'

const service = document.querySelector<HTMLMetaElement>('meta[name="assistant"]')?.content
export const canAnalyze = mode === 'telegram' && (service === 'gigachat' || service === 'compatible')
export const hasFallback = canAnalyze && document.querySelector<HTMLMetaElement>('meta[name="qwen"]')?.content === '1'
export const assistantName = service === 'gigachat' ? 'GigaChat' : 'ИИ-ассистент'
const remote = service === 'gigachat' ? 'GigaChat на платформе Cloud.ru' : 'Внешний сервис'

export function disclosure(model: AiModel = 'auto') {
  const data =
    'ваш вопрос и данные до десяти завершённых тренировок, а для подбора программы — также цель, график и группы мышц'
  const revoke = ' Согласие можно отозвать в настройках.'
  if (model === 'qwen')
    return `Qwen обработает ${data} на сервере бота. В режимах «Авто» и «${assistantName}» эти данные может получить ${remote}.${revoke}`
  if (model === 'auto' && hasFallback)
    return `В приоритете ${remote}. Он может получить ${data}. При сбое или исчерпании лимита ответит Qwen на сервере бота. Лимит расходуют только обращения в облако.${revoke}`
  const manual = hasFallback ? ' Переключения на Qwen не будет.' : ''
  return `${remote} может получить ${data}. Запросы в облако расходуют лимит.${manual}${revoke}`
}

// The remaining allowance belongs to the cloud service, never to local inference.
export function assistantMode(remaining: number | null, model: AiModel = 'auto') {
  const automatic = model === 'auto' && hasFallback
  const local = model === 'qwen' || (automatic && remaining === 0)
  const problem =
    local && !hasFallback
      ? assistantErrors.localUnavailable
      : !local && remaining === 0
        ? assistantErrors.quota
        : undefined
  const notice =
    model === 'qwen' && hasFallback
      ? 'Qwen отвечает без обращения в облако и не расходует лимит ' + assistantName + '.'
      : automatic && local
        ? 'Лимит ' + assistantName + ' исчерпан. Ответит Qwen на сервере бота без обращения в облако.'
        : undefined
  return { local, automatic, exhausted: !!problem, problem, notice }
}

export type Focus = 'summary' | 'progress' | 'next'
type Question = { sessionId: string; focus: Focus; text?: string; localOnly?: true; factsOnly?: true }
type Answer = { answer: string; sourceSessionIds: string[]; provider?: 'qwen' | 'nextpin'; plan?: Program[] }

class RetryLater extends Error {
  readonly retryAt: number
  constructor(message: string, seconds: number) {
    super(message)
    this.retryAt = Date.now() + seconds * 1000
  }
}

class RejectedAnswer extends Error {}

// Keep the provider of each cached answer even after the cloud budget changes.
export function answerSource(result: Answer) {
  return result.provider === 'qwen' ? 'Qwen' : result.provider === 'nextpin' ? 'NextPin' : assistantName
}

export async function askAssistant(
  question:
    | Question
    | { text: string; localOnly?: true }
    | { coach: 'plan' | 'week' | 'prepare'; programId?: string; localOnly?: true },
): Promise<Answer> {
  const { local, problem } = assistantMode(useRemaining.getState(), useJournal.getState().diary.aiModel)
  const facts = 'sessionId' in question && question.factsOnly && question.text
  if (problem && !facts) throw new Error(problem)
  const response = await api('ai', local && !facts ? { ...question, localOnly: true } : question).catch((error) => {
    if (error?.name === 'TimeoutError') throw new Error(assistantErrors.timeout)
    throw new Error('Нет ответа от сервера. Проверьте связь и попробуйте ещё раз.')
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    if (data?.code === 'quota') useRemaining.setState(0, true)
    const seconds = Number(response.headers.get('Retry-After'))
    const cooldown = Number.isInteger(seconds) && seconds >= 1 && seconds <= 60
    if (response.status === 429 && !data?.code && cooldown)
      throw new RetryLater('Достигнут лимит в 5 запросов к ИИ за минуту.', seconds)
    if (typeof data?.code === 'string' && Object.hasOwn(assistantErrors, data.code)) {
      const message = assistantErrors[data.code as AssistantCode]
      if (data.code === 'invalid' || data.code === 'unsafe') throw new RejectedAnswer(message)
      if (cooldown && ['localUnavailable', 'localTimeout', 'localInvalid'].includes(data.code))
        throw new RetryLater(message, seconds)
      throw new Error(message)
    }
    if (response.status === 504) throw new Error(assistantErrors.timeout)
    if (response.status === 502) throw new Error(assistantErrors.provider)
    if (response.status === 401) throw new Error('Откройте NextPin заново из Telegram.')
    if (response.status === 429 && typeof data?.error === 'string') throw new Error(data.error)
    if (response.status === 403) throw new Error('Проверьте разрешение на анализ в настройках.')
    if (response.status === 422) throw new Error('Для разбора нужна завершённая тренировка с подходами.')
    if (response.status === 503) throw new Error('Ассистент отключён на сервере.')
    throw new Error('Не удалось получить проверенный ответ. Попробуйте ещё раз.')
  }
  if (
    !data?.answer ||
    !Array.isArray(data.sourceSessionIds) ||
    (facts && data.provider !== 'nextpin') ||
    ('sessionId' in question && !data.sourceSessionIds.includes(question.sessionId))
  ) {
    throw new Error('Ответ не удалось связать с тренировкой.')
  }
  return data
}

// Results live only in this open Mini App. Returning from the diary reuses the
// same response, including while the request is waiting for synchronization.
type Review = {
  selected: Question
  phase: 'waiting' | 'loading' | 'done' | 'error' | 'stale'
  answers: Partial<Record<Focus, Answer>>
  custom?: Answer
  error?: string
  rejected?: boolean
  retryAt?: number
  retryText?: string
}
export const useReviews = create<Record<string, Review>>(() => ({}))

export function requestReview(question: Question) {
  const { diary, status, count } = useJournal.getState()
  const id = question.sessionId
  if (!canAnalyze || !diary.aiConsent || status !== 'ready') return
  if (!diary.sessions.some((s) => s.id === id && s.endedAt && s.sets.length)) return
  const old = useReviews.getState()[id]
  if (old?.phase === 'loading' || old?.phase === 'waiting') return
  const answers = old?.answers ?? {}
  // Retry-After belongs to the failed request, not to the currently visible tab.
  const cooldown =
    old?.retryAt && old.retryAt > Date.now() ? { retryAt: old.retryAt, retryText: old.retryText } : undefined
  // A queued Qwen request must stay local even if the quota resets during sync.
  const { local, exhausted } = assistantMode(useRemaining.getState(), diary.aiModel)
  const selected: Question = {
    ...question,
    text: question.text?.trim() || undefined,
    ...(exhausted && question.text && { factsOnly: true }),
    ...(local && !exhausted && { localOnly: true }),
  }
  if (!selected.text && answers[selected.focus]) {
    useReviews.setState({ [id]: { ...cooldown, selected, answers, phase: 'done' } })
    return
  }
  if (exhausted && !selected.text) return
  if (cooldown && (!selected.text || selected.text === cooldown.retryText)) return
  const job: Review = { ...cooldown, selected, answers, phase: 'waiting' }
  useReviews.setState({ [id]: job })
  if (!count) void runReview(job)
}

// Sync may replace every object even when its contents haven't changed. Only
// compare the selected session and the actual sources of each cached answer.
export function sourceChanges(before: Diary, after: Diary) {
  const checked = new Map<string, boolean>()
  return (id: string) => {
    const cached = checked.get(id)
    if (cached !== undefined) return cached
    const a = before.sessions.find((s) => s.id === id)
    const b = after.sessions.find((s) => s.id === id)
    const changed = !a?.endedAt || !b?.endedAt || !b.sets.length || (a !== b && JSON.stringify(a) !== JSON.stringify(b))
    checked.set(id, changed)
    return changed
  }
}

function forget(id: string) {
  const next = { ...useReviews.getState() }
  delete next[id]
  useReviews.setState(next, true)
}

function invalidate(job: Review, answers: Review['answers']) {
  const id = job.selected.sessionId
  if (!Object.keys(answers).length && !(job.retryAt && job.retryAt > Date.now())) return forget(id)
  useReviews.setState({ [id]: { ...job, answers, custom: undefined, phase: 'stale' } })
}

async function runReview(job: Review) {
  const { selected } = job
  const id = selected.sessionId
  const before = useJournal.getState().diary
  const active: Review = { ...job, phase: 'loading' }
  useReviews.setState({ [id]: active })
  try {
    const reply = await askAssistant(selected)
    const current = useReviews.getState()[id]
    if (current?.selected !== selected) return
    // The server tells us which comparisons it used only when it returns.
    if (reply.sourceSessionIds.some(sourceChanges(before, useJournal.getState().diary)))
      return invalidate(current, current.answers)
    const result = selected.text ? { custom: reply } : { answers: { ...current.answers, [selected.focus]: reply } }
    useReviews.setState({ [id]: { ...current, ...result, phase: 'done' } })
  } catch (error) {
    const current = useReviews.getState()[id]
    if (current?.selected !== selected) return
    const message = error instanceof Error ? error.message : 'Попробуйте ещё раз.'
    const cooldown = error instanceof RetryLater ? { retryAt: error.retryAt, retryText: selected.text } : {}
    useReviews.setState({
      [id]: { ...current, ...cooldown, phase: 'error', error: message, rejected: error instanceof RejectedAnswer },
    })
  }
}

useJournal.subscribe(({ diary, count, status }, previous) => {
  const reviews = useReviews.getState()
  const switched = (previous.diary.aiModel ?? 'auto') !== (diary.aiModel ?? 'auto')
  if (switched || !diary.aiConsent || ['conflict', 'auth', 'deleted', 'storage'].includes(status)) {
    if (Object.keys(reviews).length) useReviews.setState({}, true)
    return
  }
  const changed = sourceChanges(previous.diary, diary)
  for (const [id, review] of Object.entries(reviews)) {
    if (changed(id)) {
      forget(id)
      continue
    }
    const answers = { ...review.answers }
    let removed = false
    for (const focus of Object.keys(answers) as Focus[]) {
      if (answers[focus]?.sourceSessionIds.some(changed)) {
        delete answers[focus]
        removed = true
      }
    }
    if (
      review.phase === 'done' &&
      (review.selected.text ? review.custom?.sourceSessionIds.some(changed) : !answers[review.selected.focus])
    ) {
      invalidate(review, answers)
      continue
    }
    const job = removed ? { ...review, answers } : review
    if (removed) useReviews.setState({ [id]: job })
    if (job.phase !== 'waiting') continue
    if (status === 'offline') {
      useReviews.setState({ [id]: { ...job, phase: 'error', error: 'Сначала дождитесь синхронизации дневника.' } })
    } else if (status === 'ready' && !count) void runReview(job)
  }
})
