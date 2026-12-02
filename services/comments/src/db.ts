import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

export type CommentStatus = 'live' | 'quarantined' | 'deleted'

export interface PublicComment {
  id: string
  authorName: string
  body: string
  isAuthor: boolean
  createdAt: string
}

export interface StoredCommentRow {
  id: string
  slug: string
  author_name: string
  body: string
  is_author: number
  status: CommentStatus
  quarantine_reason: string | null
  ip_hash: string | null
  created_at: string
  deleted_at: string | null
}

export class CommentsStore {
  public readonly db: DatabaseSync

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath)
    this.init()
  }

  private init(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS comments (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL,
        author_name TEXT NOT NULL,
        body TEXT NOT NULL,
        is_author INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'quarantined', 'deleted')),
        quarantine_reason TEXT,
        ip_hash TEXT,
        created_at TEXT NOT NULL,
        deleted_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_comments_slug_status_created
        ON comments (slug, status, created_at);

      CREATE INDEX IF NOT EXISTS idx_comments_ip_created
        ON comments (ip_hash, created_at);

      CREATE INDEX IF NOT EXISTS idx_comments_created_at
        ON comments (created_at);

      CREATE TABLE IF NOT EXISTS consumed_nonces (
        jti TEXT PRIMARY KEY,
        expires_at_ms INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_consumed_nonces_exp
        ON consumed_nonces (expires_at_ms);

      CREATE TABLE IF NOT EXISTS blocked_ips (
        ip_hash TEXT PRIMARY KEY,
        reason TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      INSERT OR IGNORE INTO settings (key, value) VALUES ('posting_paused', '0');
    `)

    const cols = this.db.prepare('PRAGMA table_info(comments)').all() as Array<{ name: string }>
    if (!cols.some(c => c.name === 'quarantine_reason')) {
      this.db.exec('ALTER TABLE comments ADD COLUMN quarantine_reason TEXT;')
    }
  }

  isPostingPaused(): boolean {
    const row = this.db
      .prepare("SELECT value FROM settings WHERE key = 'posting_paused'")
      .get() as { value?: string } | undefined
    return row?.value === '1'
  }

  setPostingPaused(paused: boolean): boolean {
    const val = paused ? '1' : '0'
    this.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES ('posting_paused', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
      )
      .run(val)
    return paused
  }

  togglePostingPaused(): boolean {
    const next = !this.isPostingPaused()
    return this.setPostingPaused(next)
  }

  consumeNonceOnce(jti: string, expiresAtMs: number, nowMs: number = Date.now()): boolean {
    this.db.prepare('DELETE FROM consumed_nonces WHERE expires_at_ms <= ?').run(nowMs)
    const res = this.db
      .prepare('INSERT OR IGNORE INTO consumed_nonces (jti, expires_at_ms) VALUES (?, ?)')
      .run(jti, expiresAtMs)
    return Number(res.changes) === 1
  }

  isIpBlocked(ipHash: string): boolean {
    const row = this.db
      .prepare('SELECT 1 AS hit FROM blocked_ips WHERE ip_hash = ?')
      .get(ipHash) as { hit?: number } | undefined
    return Boolean(row?.hit)
  }

  countRecentByIp(ipHash: string, sinceIso: string): number {
    const row = this.db
      .prepare(
        'SELECT COUNT(*) AS cnt FROM comments WHERE ip_hash = ? AND is_author = 0 AND created_at >= ?'
      )
      .get(ipHash, sinceIso) as { cnt: number | bigint }
    return Number(row.cnt)
  }

  countRecentAll(sinceIso: string): number {
    const row = this.db
      .prepare(
        'SELECT COUNT(*) AS cnt FROM comments WHERE is_author = 0 AND created_at >= ?'
      )
      .get(sinceIso) as { cnt: number | bigint }
    return Number(row.cnt)
  }

  hasDuplicateNote(input: {
    slug: string
    body: string
    ipHash: string
    sinceIso: string
  }): boolean {
    const sameSlugHit = this.db
      .prepare(
        `SELECT 1 AS hit
         FROM comments
         WHERE slug = ? AND body = ? AND status IN ('live', 'quarantined')
         LIMIT 1`
      )
      .get(input.slug, input.body) as { hit?: number } | undefined
    if (sameSlugHit?.hit) return true

    const sameIpRecentHit = this.db
      .prepare(
        `SELECT 1 AS hit
         FROM comments
         WHERE ip_hash = ? AND body = ? AND created_at >= ? AND status IN ('live', 'quarantined')
         LIMIT 1`
      )
      .get(input.ipHash, input.body, input.sinceIso) as { hit?: number } | undefined
    return Boolean(sameIpRecentHit?.hit)
  }

  listLiveBySlug(slug: string): PublicComment[] {
    const rows = this.db
      .prepare(
        `SELECT id, author_name, body, is_author, created_at
         FROM comments
         WHERE slug = ? AND status = 'live'
         ORDER BY created_at ASC, rowid ASC`
      )
      .all(slug) as Array<{
      id: string
      author_name: string
      body: string
      is_author: number
      created_at: string
    }>

    return rows.map(r => ({
      id: r.id,
      authorName: r.author_name,
      body: r.body,
      isAuthor: r.is_author === 1,
      createdAt: r.created_at
    }))
  }

  listRecentModeratable(limit = 40): StoredCommentRow[] {
    return this.db
      .prepare(
        `SELECT id, slug, author_name, body, is_author, status, quarantine_reason, ip_hash, created_at, deleted_at
         FROM comments
         WHERE status IN ('quarantined', 'live')
         ORDER BY CASE WHEN status = 'quarantined' THEN 0 ELSE 1 END ASC, created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(limit) as unknown as StoredCommentRow[]
  }

  getStatusCounts(): { live: number; quarantined: number } {
    const rows = this.db
      .prepare(
        `SELECT status, COUNT(*) AS cnt
         FROM comments
         WHERE status IN ('live', 'quarantined')
         GROUP BY status`
      )
      .all() as Array<{ status: string; cnt: number | bigint }>
    let live = 0
    let quarantined = 0
    for (const r of rows) {
      if (r.status === 'live') live = Number(r.cnt)
      else if (r.status === 'quarantined') quarantined = Number(r.cnt)
    }
    return { live, quarantined }
  }

  listForBot(opts: {
    statuses: Array<'live' | 'quarantined'>
    limit: number
    sinceIso?: string | null
  }): StoredCommentRow[] {
    if (opts.statuses.length === 0) return []
    const placeholders = opts.statuses.map(() => '?').join(', ')
    const params: Array<string | number> = [...opts.statuses]
    let whereClause = `status IN (${placeholders})`
    if (opts.sinceIso) {
      whereClause += ' AND created_at >= ?'
      params.push(opts.sinceIso)
    }
    params.push(opts.limit)

    return this.db
      .prepare(
        `SELECT id, slug, author_name, body, is_author, status, quarantine_reason, ip_hash, created_at, deleted_at
         FROM comments
         WHERE ${whereClause}
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(...params) as unknown as StoredCommentRow[]
  }

  getById(id: string): StoredCommentRow | null {
    const row = this.db
      .prepare(
        `SELECT id, slug, author_name, body, is_author, status, quarantine_reason, ip_hash, created_at, deleted_at
         FROM comments
         WHERE id = ?`
      )
      .get(id) as unknown as StoredCommentRow | undefined
    return row || null
  }

  insertComment(input: {
    slug: string
    authorName: string
    body: string
    isAuthor: boolean
    status?: 'live' | 'quarantined'
    quarantineReason?: string | null
    ipHash: string | null
    nowMs?: number
  }): PublicComment {
    const id = randomUUID()
    const createdAt = new Date(input.nowMs ?? Date.now()).toISOString()
    const status = input.status ?? 'live'
    const quarantineReason = status === 'quarantined' ? (input.quarantineReason ?? 'flagged') : null

    this.db
      .prepare(
        `INSERT INTO comments (id, slug, author_name, body, is_author, status, quarantine_reason, ip_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.slug,
        input.authorName,
        input.body,
        input.isAuthor ? 1 : 0,
        status,
        quarantineReason,
        input.ipHash,
        createdAt
      )

    return {
      id,
      authorName: input.authorName,
      body: input.body,
      isAuthor: input.isAuthor,
      createdAt
    }
  }

  approveComment(id: string): StoredCommentRow | null {
    const existing = this.getById(id)
    if (!existing || existing.status === 'deleted') return null
    this.db
      .prepare("UPDATE comments SET status = 'live', quarantine_reason = NULL WHERE id = ?")
      .run(id)
    return this.getById(id)
  }

  quarantineByBot(id: string, reason: string):
    | { ok: true; row: StoredCommentRow }
    | { ok: false; code: 400 | 403 | 404; error: string } {
    const existing = this.getById(id)
    if (!existing) {
      return { ok: false, code: 404, error: 'Comment not found.' }
    }
    if (existing.is_author === 1) {
      return { ok: false, code: 403, error: 'Author comments cannot be quarantined by bot.' }
    }
    if (existing.status === 'deleted') {
      return { ok: false, code: 400, error: 'Deleted comments cannot be quarantined.' }
    }
    const cleanReason = reason.replace(/^bot:\s*/i, '').trim()
    const taggedReason = `bot: ${cleanReason}`
    this.db
      .prepare("UPDATE comments SET status = 'quarantined', quarantine_reason = ? WHERE id = ?")
      .run(taggedReason, id)
    return { ok: true, row: this.getById(id)! }
  }

  softDeleteComment(id: string, nowMs: number = Date.now()): StoredCommentRow | null {
    const existing = this.getById(id)
    if (!existing) return null
    const deletedAt = new Date(nowMs).toISOString()
    this.db
      .prepare("UPDATE comments SET status = 'deleted', deleted_at = ? WHERE id = ?")
      .run(deletedAt, id)
    return this.getById(id)
  }

  deleteAndBlockIp(id: string, nowMs: number = Date.now()): {
    comment: StoredCommentRow | null
    ipBlocked: boolean
  } {
    const existing = this.getById(id)
    if (!existing) {
      return { comment: null, ipBlocked: false }
    }
    const ts = new Date(nowMs).toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db
        .prepare("UPDATE comments SET status = 'deleted', deleted_at = ? WHERE id = ?")
        .run(ts, id)
      let ipBlocked = false
      if (existing.ip_hash) {
        this.db
          .prepare(
            `INSERT INTO blocked_ips (ip_hash, reason, created_at)
             VALUES (?, ?, ?)
             ON CONFLICT(ip_hash) DO UPDATE SET reason = excluded.reason`
          )
          .run(existing.ip_hash, `Blocked via comment ${id} on ${existing.slug}`, ts)
        ipBlocked = true
      }
      this.db.exec('COMMIT')
      return { comment: this.getById(id), ipBlocked }
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  vacuumInto(destFilePath: string): void {
    this.db.prepare('VACUUM INTO ?').run(destFilePath)
  }

  close(): void {
    this.db.close()
  }
}
