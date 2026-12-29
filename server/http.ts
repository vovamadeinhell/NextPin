import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { z } from 'zod'
import { AssistantError, questionSchema, type Assistant } from './assistant.ts'
import { verifyInitData } from './auth.ts'
import { chat, chatSchema } from './chat.ts'
import { InvalidOperation, revisionSchema, type Journal } from './store.ts'

type Mode = { mode: 'simulator' } | { mode: 'telegram'; token: string }
const media: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain',
}

function json(res: ServerResponse, status: number, data?: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

class BadRequest extends Error {
  readonly status: number
  constructor(status: number) {
    super('Bad request')
    this.status = status
  }
}

async function body(req: IncomingMessage, limit: number): Promise<unknown> {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new BadRequest(415)
  if (Number(req.headers['content-length']) > limit) throw new BadRequest(413)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk)
    size += bytes.length
    if (size > limit) {
      req.resume()
      throw new BadRequest(413)
    }
    chunks.push(bytes)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    throw new BadRequest(400)
  }
}

function authenticate(req: IncomingMessage, config: Mode) {
  if (config.mode === 'simulator') {
    const origin = req.headers.origin
    if (origin && origin !== 'http://' + req.headers.host) throw new BadRequest(403)
    if (req.method !== 'GET' && !origin && req.headers['x-nextpin'] !== '1') throw new BadRequest(403)
    return 1
  }
  const auth = req.headers.authorization
  if (!auth?.startsWith('tma ')) throw new BadRequest(401)
  try {
    return verifyInitData(auth.slice(4), config.token)
  } catch {
    throw new BadRequest(401)
  }
}

async function asset(res: ServerResponse, root: string, path: string, mode: Mode['mode'], ask: Assistant) {
  const file = path === '/' ? '/index.html' : path
  const mime = media[extname(file)]
  if (!mime || !/^\/[a-zA-Z0-9_.\/-]+$/.test(file) || file.split('/').some((s) => s.startsWith('.'))) {
    throw new BadRequest(404)
  }
  const buffer = await readFile(join(root, file)).catch(() => {
    throw new BadRequest(404)
  })
  if (file === '/index.html') {
    const sdk = mode === 'telegram' ? '<script src="https://telegram.org/js/telegram-web-app.js?65"></script>' : ''
    const fallback = mode === 'telegram' && ask.qwen ? '<meta name="qwen" content="1">' : ''
    const html = buffer
      .toString()
      .replace(
        '<head>',
        `<head><meta name="mode" content="${mode}"><meta name="assistant" content="${ask.service}">${fallback}${sdk}`,
      )
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(html)
    return
  }
  if (file.startsWith('/assets/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
  res.setHeader('Content-Type', mime)
  res.end(buffer)
}

export function createHttpServer(db: Journal, config: Mode, ask: Assistant, root = 'dist') {
  const telegram = config.mode === 'telegram'
  const script = telegram ? ' https://telegram.org' : ''
  const frames = telegram ? ' https://web.telegram.org https://*.telegram.org' : ''
  return createServer({ requestTimeout: 30_000, headersTimeout: 10_000, maxHeaderSize: 24_576 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; script-src 'self'${script}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'${frames}`,
    )
    try {
      if (!telegram && !/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(req.headers.host ?? ''))
        throw new BadRequest(403)
      const url = new URL(req.url ?? '/', 'http://localhost')
      const path = url.pathname
      if (path === '/health' && req.method === 'GET') return json(res, 200, { ok: true })
      if (req.method === 'GET' && !path.startsWith('/api/')) return await asset(res, root, path, config.mode, ask)
      const user = authenticate(req, config)
      // The chat and the app share a daily allowance, independent of the diary revision.
      function showRemaining() {
        if (!telegram) return
        const remaining = ask.quota(user)
        if (remaining !== undefined) res.setHeader('X-NextPin-AI-Remaining', remaining)
      }

      if (req.method === 'GET' && path === '/api/backups') {
        if (!url.searchParams.has('id')) return json(res, 200, db.copies(user))
        const id = Number(url.searchParams.get('id'))
        if (!Number.isSafeInteger(id) || id <= 0) throw new BadRequest(400)
        const copy = db.copy(user, id)
        if (!copy) throw new BadRequest(404)
        return json(res, 200, copy)
      }
      if (req.method === 'GET' && path === '/api/state') {
        showRemaining()
        const revision = Number(url.searchParams.get('revision'))
        if (Number.isSafeInteger(revision) && revision > 0 && db.unchanged(user, revision)) return json(res, 204)
        return json(res, 200, db.read(user))
      }
      if (req.method === 'POST' && path === '/api/operation') {
        const result = db.commit(user, await body(req, 16 * 1024 * 1024))
        showRemaining()
        return json(res, result.status, result.snapshot)
      }
      if (req.method === 'DELETE' && path === '/api/profile') {
        const { revision } = z.strictObject({ revision: revisionSchema }).parse(await body(req, 1024))
        const conflict = db.deleteProfile(user, revision)
        return conflict ? json(res, 409, conflict) : json(res, 204)
      }
      if (req.method === 'POST' && path === '/api/chat' && !telegram) {
        const input = chatSchema.parse(await body(req, 8192))
        return json(res, 200, chat(db, user, input))
      }
      if (req.method === 'POST' && path === '/api/ai' && telegram) {
        const question = questionSchema.parse(await body(req, 8192))
        let answer
        try {
          answer = await ask(user, db.read(user).diary, question)
        } finally {
          // Upstream failures can also consume the last available request.
          showRemaining()
        }
        return json(res, 200, answer)
      }
      if (path === '/api/ai' && !telegram) throw new BadRequest(503)
      throw new BadRequest(404)
    } catch (error) {
      if (error instanceof AssistantError) {
        if (error.retryAfterSeconds) res.setHeader('Retry-After', error.retryAfterSeconds)
        return json(res, error.status, { error: error.message, code: error.code })
      }
      if (error instanceof BadRequest) return json(res, error.status, { error: 'Запрос отклонён.' })
      if (error instanceof InvalidOperation || error instanceof z.ZodError)
        return json(res, 422, { error: 'Проверьте данные.' })
      console.error('Сбой при обработке запроса NextPin.')
      return json(res, 500, { error: 'Не удалось обработать запрос.' })
    }
  })
}
