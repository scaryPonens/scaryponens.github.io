import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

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
  status: 'live' | 'deleted'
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
        status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'deleted')),
        ip_hash TEXT,
        created_at TEXT NOT NULL,
        deleted_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_comments_slug_status_created
        ON comments (slug, status, created_at);

      CREATE INDEX IF NOT EXISTS idx_comments_ip_created
        ON comments (ip_hash, created_at);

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
      .prepare("INSERT INTO settings (key, value) VALUES ('posting_paused', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(val)
    return paused
  }

  togglePostingPaused(): boolean {
    const next = !this.isPostingPaused()
    return this.setPostingPaused(next)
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

  listRecentLive(limit = 30): StoredCommentRow[] {
    return this.db
      .prepare(
        `SELECT id, slug, author_name, body, is_author, status, ip_hash, created_at, deleted_at
         FROM comments
         WHERE status = 'live'
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(limit) as unknown as StoredCommentRow[]
  }

  getById(id: string): StoredCommentRow | null {
    const row = this.db
      .prepare(
        `SELECT id, slug, author_name, body, is_author, status, ip_hash, created_at, deleted_at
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
    ipHash: string | null
    nowMs?: number
  }): PublicComment {
    const id = randomUUID()
    const createdAt = new Date(input.nowMs ?? Date.now()).toISOString()
    this.db
      .prepare(
        `INSERT INTO comments (id, slug, author_name, body, is_author, status, ip_hash, created_at)
         VALUES (?, ?, ?, ?, ?, 'live', ?, ?)`
      )
      .run(id, input.slug, input.authorName, input.body, input.isAuthor ? 1 : 0, input.ipHash, createdAt)

    return {
      id,
      authorName: input.authorName,
      body: input.body,
      isAuthor: input.isAuthor,
      createdAt
    }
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
