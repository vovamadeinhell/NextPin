import { createHash, randomBytes, randomInt } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync, gunzipSync } from 'node:zlib'
import { z } from 'zod'
import type { Diary, Snapshot } from '../src/model.ts'
import { revisionStride } from '../src/queue.ts'
import { actionSchema, active, apply, emptyDiary, restDeadline, type Action } from '../src/state.ts'

export const revisionSchema = z.number().int().positive()
export const operationSchema = z.strictObject({
  operationId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  revision: revisionSchema,
  action: actionSchema,
})

type Commit = { status: 200 | 409; snapshot: Snapshot }
export class InvalidOperation extends Error {}
export function nextMonday(now: number) {
  const d = new Date(now)
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + ((8 - d.getUTCDay()) % 7), 6)
  return next > now ? next : next + 7 * 86400000
}

export class Journal {
  private readonly db: DatabaseSync
  private readonly initial: () => Diary

  constructor(filename: string, initial: () => Diary = emptyDiary) {
    this.initial = initial
    this.db = new DatabaseSync(filename)
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS profiles (
        user_id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, diary TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS operations (
        user_id INTEGER REFERENCES profiles ON DELETE CASCADE, op_id TEXT,
        digest TEXT NOT NULL, PRIMARY KEY (user_id, op_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS drafts (
        user_id INTEGER REFERENCES profiles ON DELETE CASCADE, token TEXT,
        revision INTEGER NOT NULL, message TEXT NOT NULL, expires INTEGER NOT NULL,
        PRIMARY KEY (user_id, token)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS drafts_expiry ON drafts(expires);
      CREATE TABLE IF NOT EXISTS rest_notifications (
        user_id INTEGER PRIMARY KEY REFERENCES profiles ON DELETE CASCADE,
        set_id TEXT NOT NULL, deadline INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS rest_notifications_due ON rest_notifications(deadline);
      CREATE TABLE IF NOT EXISTS weekly_notifications (
        user_id INTEGER PRIMARY KEY REFERENCES profiles ON DELETE CASCADE, due INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS weekly_due ON weekly_notifications(due);
      CREATE TABLE IF NOT EXISTS journal_copies (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES profiles ON DELETE CASCADE,
        created INTEGER NOT NULL, kind TEXT NOT NULL, diary BLOB NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS journal_copies_user ON journal_copies(user_id,id DESC);
      CREATE TABLE IF NOT EXISTS analysis_usage (
        user_id INTEGER PRIMARY KEY, day TEXT NOT NULL, attempts INTEGER NOT NULL
      ) STRICT;
    `)
    this.db.prepare('DELETE FROM drafts WHERE expires <= ?').run(Date.now())
  }

  private atomic<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  read(user: number): Snapshot {
    const sql = this.db.prepare('SELECT revision, diary FROM profiles WHERE user_id = ?')
    let row = sql.get(user)
    if (!row) {
      // High bits identify a journal generation. The queue rebases only within that generation.
      this.db
        .prepare('INSERT OR IGNORE INTO profiles VALUES (?, ?, ?)')
        .run(user, randomInt(1, 2 ** 32) * revisionStride, JSON.stringify(this.initial()))
      row = sql.get(user)
    }
    if (!row) throw new Error('Missing profile')
    return { revision: Number(row.revision), diary: JSON.parse(String(row.diary)) as Diary }
  }

  unchanged(user: number, revision: number) {
    return !!this.db.prepare('SELECT 1 FROM profiles WHERE user_id = ? AND revision = ?').get(user, revision)
  }

  commit(user: number, input: unknown): Commit {
    const validated = operationSchema.safeParse(input)
    if (!validated.success) throw new InvalidOperation()
    const { operationId, revision, action } = validated.data
    const digest = createHash('sha256').update(JSON.stringify(action)).digest('hex')
    return this.atomic(() => {
      const current = this.read(user)
      // A retry after a lost HTTP reply must succeed even with a stale revision.
      const existing = this.db
        .prepare('SELECT digest FROM operations WHERE user_id = ? AND op_id = ?')
        .get(user, operationId)
      if (existing) {
        if (existing.digest !== digest) throw new InvalidOperation()
        return { status: 200, snapshot: current }
      }
      if (revision !== current.revision) return { status: 409, snapshot: current }

      let diary: Diary
      try {
        diary = apply(current.diary, action)
      } catch {
        throw new InvalidOperation()
      }
      let nextRevision = revision + 1
      if (action.type === 'import') {
        // Imports can restore an old session ID. Reject pending appends from its previous lifetime.
        nextRevision = (Math.floor(revision / revisionStride) + 1) * revisionStride
      }
      if (action.type === 'import' || action.type === 'deleteSession') this.saveCopy(user, current.diary, action.type)
      else if (
        action.type === 'finish' &&
        diary.sessions.at(-1)?.id === action.sessionId &&
        diary.sessions.at(-1)?.endedAt
      )
        this.saveCopy(user, diary, 'finish')
      else if (
        this.db
          .prepare('SELECT 1 FROM journal_copies WHERE user_id=? AND created>=? LIMIT 1')
          .get(user, Math.floor(Date.now() / 86400000) * 86400000) === undefined &&
        (current.diary.sessions.length || current.diary.measurements.length || current.diary.programs?.length)
      )
        this.saveCopy(user, current.diary, 'daily')
      if (action.type === 'weeklyReport' || action.type === 'import') {
        if (!diary.weeklyReport) this.db.prepare('DELETE FROM weekly_notifications WHERE user_id=?').run(user)
        else
          this.db.prepare('INSERT OR IGNORE INTO weekly_notifications VALUES (?,?)').run(user, nextMonday(Date.now()))
      }
      this.db
        .prepare('UPDATE profiles SET revision = ?, diary = ? WHERE user_id = ?')
        .run(nextRevision, JSON.stringify(diary), user)
      this.db.prepare('INSERT INTO operations VALUES (?, ?, ?)').run(user, operationId, digest)
      this.db.prepare('DELETE FROM drafts WHERE user_id = ?').run(user)
      if (current.diary.restNotifications || diary.restNotifications) this.syncRestNotification(user, diary, action)
      return { status: 200, snapshot: { diary, revision: nextRevision } }
    })
  }

  private saveCopy(user: number, diary: Diary, kind: string) {
    const now = Date.now()
    // One end-of-day snapshot plus separate checkpoints before destructive actions.
    if (kind === 'finish')
      this.db
        .prepare("DELETE FROM journal_copies WHERE user_id=? AND kind='finish' AND created>=?")
        .run(user, Math.floor(now / 86400000) * 86400000)
    const copy = gzipSync(JSON.stringify(diary), { level: 1 })
    this.db
      .prepare('INSERT INTO journal_copies (user_id,created,kind,diary) VALUES (?,?,?,?)')
      .run(user, now, kind, copy)
    this.db
      .prepare(
        'DELETE FROM journal_copies WHERE user_id=? AND id NOT IN (SELECT id FROM journal_copies WHERE user_id=? ORDER BY id DESC LIMIT 7)',
      )
      .run(user, user)
  }
  copies(user: number) {
    return this.db.prepare('SELECT id,created,kind FROM journal_copies WHERE user_id=? ORDER BY id DESC').all(user)
  }
  copy(user: number, id: number): Diary | undefined {
    const data = this.db.prepare('SELECT diary FROM journal_copies WHERE user_id=? AND id=?').get(user, id)?.diary
    if (data instanceof Uint8Array) return JSON.parse(gunzipSync(data).toString('utf8'))
  }
  weeklyDiary(user: number): Diary | undefined {
    const row = this.db
      .prepare('SELECT diary FROM profiles JOIN weekly_notifications USING(user_id) WHERE user_id=?')
      .get(user)
    if (row) return JSON.parse(String(row.diary))
  }
  takeWeekly(now = Date.now()) {
    return this.atomic(() => {
      const due = this.db
        .prepare('SELECT user_id,due FROM weekly_notifications WHERE due<=? ORDER BY due LIMIT 10')
        .all(now)
      const result: { user: number; at: number }[] = []
      for (const row of due) {
        const user = Number(row.user_id)
        this.db.prepare('UPDATE weekly_notifications SET due=? WHERE user_id=?').run(nextMonday(now), user)
        if (now - Number(row.due) < 24 * 3600000) result.push({ user, at: Number(row.due) })
      }
      return result
    })
  }
  private syncRestNotification(user: number, diary: Diary, action: Action) {
    const last = active(diary)?.sets.at(-1)
    const deadline = diary.restNotifications ? restDeadline(diary) : 0
    const newSet = action.type === 'log' && action.set.id === last?.id
    if (!last || !deadline || ((newSet || action.type === 'adjustRest') && deadline <= Date.now())) {
      this.db.prepare('DELETE FROM rest_notifications WHERE user_id = ?').run(user)
    } else if (newSet) {
      this.db
        .prepare(
          `INSERT INTO rest_notifications VALUES (?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET set_id = excluded.set_id, deadline = excluded.deadline`,
        )
        .run(user, last.id, deadline)
    } else if (action.type === 'adjustRest') {
      // Neither extending a delivered timer nor opting in midway re-arms an old set.
      this.db
        .prepare('UPDATE rest_notifications SET deadline = ? WHERE user_id = ? AND set_id = ?')
        .run(deadline, user, last.id)
    } else if (action.type === 'restore') {
      this.db.prepare('DELETE FROM rest_notifications WHERE user_id = ? AND set_id <> ?').run(user, last.id)
    }
  }

  takeRestNotifications(now = Date.now()): number[] {
    const oldest = this.db.prepare('SELECT deadline FROM rest_notifications ORDER BY deadline LIMIT 1').get()
    if (!oldest || Number(oldest.deadline) > now) return []
    const cutoff = now - 30_000
    if (Number(oldest.deadline) < cutoff) {
      this.db.prepare('DELETE FROM rest_notifications WHERE deadline < ?').run(cutoff)
    }
    // Atomically consume before sending. A second worker or a restart cannot duplicate an alert.
    return this.db
      .prepare(
        `DELETE FROM rest_notifications WHERE user_id IN (
           SELECT user_id FROM rest_notifications WHERE deadline BETWEEN ? AND ? ORDER BY deadline LIMIT 10
         ) RETURNING user_id`,
      )
      .all(cutoff, now)
      .map((row) => Number(row.user_id))
  }

  remainingAnalysis(
    user: number,
    limits: { personal: number; total: number },
    day = new Date().toISOString().slice(0, 10),
  ) {
    const count = this.db.prepare('SELECT attempts FROM analysis_usage WHERE user_id = ? AND day = ?')
    const personal = limits.personal - Number(count.get(user, day)?.attempts ?? 0)
    const shared = limits.total - Number(count.get(0, day)?.attempts ?? 0)
    return Math.max(0, Math.min(personal, shared))
  }

  reserveAnalysis(user: number, limits: { personal: number; total: number }) {
    // Telegram user IDs are positive. Row zero counts attempts for the whole bot.
    const day = new Date().toISOString().slice(0, 10)
    return this.atomic(() => {
      this.db.prepare('DELETE FROM analysis_usage WHERE day <> ?').run(day)
      if (!this.remainingAnalysis(user, limits, day)) return false
      this.db
        .prepare(
          `INSERT INTO analysis_usage VALUES (0, ?, 1), (?, ?, 1)
        ON CONFLICT(user_id) DO UPDATE SET attempts = attempts + 1`,
        )
        .run(day, user, day)
      return true
    })
  }

  deleteProfile(user: number, revision: number): Snapshot | null {
    return this.atomic(() => {
      const current = this.db.prepare('SELECT revision FROM profiles WHERE user_id = ?').get(user)
      if (current && current.revision !== revision) return this.read(user)
      this.db.prepare('DELETE FROM profiles WHERE user_id = ?').run(user)
      this.db.prepare('DELETE FROM analysis_usage WHERE user_id = ?').run(user)
      return null
    })
  }

  createDraft(user: number, revision: number, message: string, kind: 'keyboard' | 'text' = 'text'): string {
    const token = (kind === 'keyboard' ? 'k' : '') + randomBytes(16).toString('hex')
    this.db.prepare('DELETE FROM drafts WHERE expires <= ?').run(Date.now())
    this.db
      .prepare('INSERT INTO drafts VALUES (?, ?, ?, ?, ?)')
      .run(user, token, revision, message, Date.now() + 30 * 60_000)
    return token
  }

  // A tap consumes one screen, including its previous save and cancel buttons.
  // The separate namespace prevents text drafts from being read as actions.
  takeKeyboard(user: number, token: string, revision: number): string | null {
    if (!/^k[a-f0-9]{32}$/.test(token)) return null
    const row = this.db
      .prepare('DELETE FROM drafts WHERE user_id = ? AND token = ? AND revision = ? AND expires > ? RETURNING message')
      .get(user, token, revision, Date.now())
    return row ? String(row.message) : null
  }

  getDraft(user: number, token: string, revision: number): string | null {
    const row = this.db
      .prepare('SELECT message FROM drafts WHERE user_id = ? AND token = ? AND revision = ? AND expires > ?')
      .get(user, token, revision, Date.now())
    return row ? String(row.message) : null
  }

  close() {
    this.db.close()
  }
}
