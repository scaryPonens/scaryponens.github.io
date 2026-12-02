import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { isOriginAllowed, isValidSlug, type ServiceConfig } from './config.js'
import type { CommentsStore } from './db.js'
import {
  buildSignedModUrl,
  hashClientIp,
  MOD_LINK_TTL_SECONDS,
  safeCompareToken,
  signModParams,
  verifyModParams
} from './hmac.js'
import { sendTelegramModerationAlert } from './telegram.js'
import {
  renderAdminPage,
  renderModConfirmPage,
  renderModErrorPage,
  renderModResultPage
} from './ui.js'

const AUTHOR_DISPLAY_NAME = 'Reuben Peter-Paul'
const MIN_DWELL_MS = 3_000
const MAX_DWELL_MS = 24 * 60 * 60 * 1_000
const RATE_LIMIT_PER_MIN = 3
const RATE_LIMIT_PER_HOUR = 10

const RESERVED_NORMALIZED_NAMES = new Set([
  'reuben',
  'reuben peter-paul',
  'reuben peter paul',
  'reuben peterpaul',
  'scaryponens',
  'author'
])

const RESERVED_COMPACT_NAMES = new Set([
  'reuben',
  'reubenpeterpaul',
  'scaryponens',
  'author'
])

const RAW_HTML_TAG_RE = /<[a-z!/][\s\S]*?>/i
const URL_TOKEN_RE = /https?:\/\/\S+|www\.\S+/gi

export interface CreateAppOptions {
  config: ServiceConfig
  store: CommentsStore
  nowFn?: () => number
  fetchImpl?: typeof fetch
  resolveClientIp?: (c: Context) => string
}

function isReservedAuthorName(name: string): boolean {
  const normalized = name
    .toLowerCase()
    .replace(/[\s._-]+/g, ' ')
    .trim()
  if (RESERVED_NORMALIZED_NAMES.has(normalized)) {
    return true
  }
  const compact = name.toLowerCase().replace(/[^a-z0-9]/g, '')
  return RESERVED_COMPACT_NAMES.has(compact)
}

function extractClientIpDefault(c: Context): string {
  const xff = c.req.header('x-forwarded-for')
  if (xff) {
    const first = xff.split(',')[0]?.trim()
    if (first) return first
  }
  const realIp = c.req.header('x-real-ip')?.trim()
  if (realIp) return realIp
  return '127.0.0.1'
}

function resolveServiceBaseUrl(c: Context, config: ServiceConfig): string {
  if (config.publicBaseUrl) {
    return config.publicBaseUrl
  }
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() || 'http'
  const host = c.req.header('x-forwarded-host')?.split(',')[0]?.trim() || c.req.header('host')
  if (host) {
    return `${proto}://${host}`
  }
  const parsed = new URL(c.req.url)
  return parsed.origin
}

function applyCorsHeaders(c: Context, config: ServiceConfig): void {
  c.header('Vary', 'Origin')
  const origin = c.req.header('origin')
  if (origin && isOriginAllowed(origin, config)) {
    c.header('Access-Control-Allow-Origin', origin.trim().replace(/\/+$/, ''))
    c.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    c.header('Access-Control-Allow-Headers', 'Content-Type')
    c.header('Access-Control-Max-Age', '86400')
  } else if (!origin) {
    c.header('Access-Control-Allow-Origin', config.primaryAllowedOrigin)
  }
}

function extractBearerToken(c: Context): string | null {
  const auth = c.req.header('authorization') || ''
  const match = auth.match(/^Bearer\s+(.+)$/i)
  return match ? match[1].trim() : null
}

function applyNoStoreSecurityHeaders(c: Context): void {
  c.header('Cache-Control', 'no-store')
  c.header('Referrer-Policy', 'no-referrer')
  c.header('X-Content-Type-Options', 'nosniff')
}

export function createCommentsApp(options: CreateAppOptions): Hono {
  const { config, store } = options
  const nowFn = options.nowFn ?? (() => Date.now())
  const fetchImpl = options.fetchImpl ?? fetch
  const getClientIp = options.resolveClientIp ?? extractClientIpDefault

  const app = new Hono()

  app.get('/healthz', c => {
    return c.json({
      ok: true,
      postingPaused: store.isPostingPaused()
    })
  })

  app.options('/comments', c => {
    const origin = c.req.header('origin')
    if (!origin || !isOriginAllowed(origin, config)) {
      return c.json({ error: 'Forbidden origin.' }, 403)
    }
    applyCorsHeaders(c, config)
    return c.body(null, 204)
  })

  app.get('/comments', c => {
    applyCorsHeaders(c, config)
    c.header('Cache-Control', 'no-store')

    const slug = c.req.query('slug')
    if (!isValidSlug(slug, config)) {
      return c.json({ error: 'Invalid page slug.' }, 400)
    }

    const comments = store.listLiveBySlug(slug)
    return c.json({
      slug,
      postingPaused: store.isPostingPaused(),
      comments
    })
  })

  app.post('/comments', async c => {
    applyCorsHeaders(c, config)
    c.header('Cache-Control', 'no-store')

    const origin = c.req.header('origin')
    if (config.isProduction) {
      if (!origin || !isOriginAllowed(origin, config)) {
        return c.json({ error: 'Forbidden origin.' }, 403)
      }
    } else if (origin && !isOriginAllowed(origin, config)) {
      return c.json({ error: 'Forbidden origin.' }, 403)
    }

    let payload: Record<string, unknown>
    try {
      const parsed = await c.req.json()
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return c.json({ error: 'Invalid JSON body.' }, 400)
      }
      payload = parsed as Record<string, unknown>
    } catch {
      return c.json({ error: 'Invalid JSON body.' }, 400)
    }

    // 1. Emergency pause check
    if (store.isPostingPaused()) {
      return c.json({ error: 'Comments are temporarily paused.' }, 503)
    }

    // 2. Blocked IP check (never store raw IP)
    const rawIp = getClientIp(c)
    const ipHash = hashClientIp(rawIp, config.hmacSecret)
    if (store.isIpBlocked(ipHash)) {
      return c.json({ error: 'Unable to post comment.' }, 403)
    }

    // 3. Honeypot field (`website`): silent 202 drop with zero DB insert & zero Telegram alert
    if (typeof payload.website === 'string' && payload.website.length > 0) {
      return c.json({ ok: true, ignored: true }, 202)
    }

    // 4. Minimum dwell check (`openedAtMs`): >= 3000ms and <= 24h
    const nowMs = nowFn()
    const openedAtMs = payload.openedAtMs
    if (typeof openedAtMs !== 'number' || !Number.isFinite(openedAtMs)) {
      return c.json(
        { error: 'Submitted too quickly — wait a moment and try again.' },
        400
      )
    }
    const elapsedMs = nowMs - openedAtMs
    if (elapsedMs < MIN_DWELL_MS || elapsedMs > MAX_DWELL_MS) {
      return c.json(
        { error: 'Submitted too quickly — wait a moment and try again.' },
        400
      )
    }

    // 5. Slug allowlist check
    const slug = payload.slug
    if (!isValidSlug(slug, config)) {
      return c.json({ error: 'Invalid page slug.' }, 400)
    }

    // 6. Author name & reserved author name check
    if (typeof payload.authorName !== 'string') {
      return c.json({ error: 'Please enter your name.' }, 400)
    }
    const authorName = payload.authorName.trim()
    if (
      authorName.length < 1 ||
      authorName.length > 60 ||
      /[\r\n]/.test(authorName)
    ) {
      return c.json({ error: 'Name must be 1–60 characters on a single line.' }, 400)
    }
    if (isReservedAuthorName(authorName)) {
      return c.json({ error: 'That name is reserved for the author.' }, 400)
    }

    // 7. Plain-text & link-spam check
    if (typeof payload.body !== 'string') {
      return c.json({ error: 'Please enter a note.' }, 400)
    }
    const body = payload.body.replace(/\r\n?/g, '\n').trim()
    if (body.length < 1 || body.length > 2000) {
      return c.json({ error: 'Note must be between 1 and 2,000 characters.' }, 400)
    }
    if (RAW_HTML_TAG_RE.test(body)) {
      return c.json({ error: 'Plain text only — HTML tags are not allowed.' }, 400)
    }
    const urlMatches = body.match(URL_TOKEN_RE) || []
    if (urlMatches.length >= 2) {
      return c.json({ error: 'Plain text only — at most one link per note.' }, 400)
    }

    // 8. Per-IP rate limit: max 3 per 60s and max 10 per hour
    const oneMinAgoIso = new Date(nowMs - 60_000).toISOString()
    const oneHourAgoIso = new Date(nowMs - 3_600_000).toISOString()
    if (
      store.countRecentByIp(ipHash, oneMinAgoIso) >= RATE_LIMIT_PER_MIN ||
      store.countRecentByIp(ipHash, oneHourAgoIso) >= RATE_LIMIT_PER_HOUR
    ) {
      return c.json({ error: 'Too many notes — please try again later.' }, 429)
    }

    // 9. Immediate publish + non-blocking Telegram moderation alert
    const comment = store.insertComment({
      slug,
      authorName,
      body,
      isAuthor: false,
      ipHash,
      nowMs
    })

    const serviceBaseUrl = resolveServiceBaseUrl(c, config)
    void sendTelegramModerationAlert({
      config,
      serviceBaseUrl,
      slug,
      comment,
      nowMs,
      fetchImpl
    }).catch(err => {
      console.error('[comments] Telegram alert error:', err instanceof Error ? err.message : err)
    })

    return c.json({ comment }, 201)
  })

  // GET /mod — strictly non-mutating confirmation UI (safe against Telegram link-preview crawlers)
  app.get('/mod', c => {
    applyNoStoreSecurityHeaders(c)
    const nowMs = nowFn()
    const rawSig = c.req.query('sig') || ''
    const verification = verifyModParams(
      {
        action: c.req.query('action'),
        id: c.req.query('id'),
        slug: c.req.query('slug'),
        exp: c.req.query('exp'),
        sig: rawSig
      },
      config.hmacSecret,
      nowMs
    )

    if (!verification.ok) {
      return c.html(renderModErrorPage(verification.reason), 403)
    }

    const { params } = verification
    const comment = params.id ? store.getById(params.id) : null
    const serviceBaseUrl = resolveServiceBaseUrl(c, config)

    let extraLinks: { deleteUrl?: string; blockUrl?: string } | undefined
    if (params.action === 'reply' && comment) {
      extraLinks = {
        deleteUrl: buildSignedModUrl(
          serviceBaseUrl,
          { action: 'delete', id: comment.id, slug: comment.slug, exp: params.exp },
          config.hmacSecret,
          nowMs
        ),
        blockUrl: buildSignedModUrl(
          serviceBaseUrl,
          { action: 'block', id: comment.id, slug: comment.slug, exp: params.exp },
          config.hmacSecret,
          nowMs
        )
      }
    }

    return c.html(
      renderModConfirmPage({
        params,
        sig: rawSig.trim().toLowerCase(),
        comment,
        postingPaused: store.isPostingPaused(),
        siteBaseUrl: config.siteBaseUrl,
        extraLinks
      }),
      200
    )
  })

  // POST /mod — executes HMAC-verified moderation action or author reply
  app.post('/mod', async c => {
    applyNoStoreSecurityHeaders(c)
    const nowMs = nowFn()
    const contentType = (c.req.header('content-type') || '').toLowerCase()
    const wantsJson = (c.req.header('accept') || '').includes('application/json')

    let fields: Record<string, string> = {}
    if (contentType.includes('application/json')) {
      try {
        const json = await c.req.json()
        if (json && typeof json === 'object') {
          for (const [k, v] of Object.entries(json as Record<string, unknown>)) {
            if (v !== undefined && v !== null) fields[k] = String(v)
          }
        }
      } catch {
        return wantsJson
          ? c.json({ error: 'Invalid JSON payload.' }, 400)
          : c.html(renderModErrorPage('Invalid request body.'), 400)
      }
    } else {
      const formData = await c.req.parseBody()
      for (const [k, v] of Object.entries(formData)) {
        if (typeof v === 'string') fields[k] = v
      }
    }

    const verification = verifyModParams(
      {
        action: fields.action,
        id: fields.id,
        slug: fields.slug,
        exp: fields.exp,
        sig: fields.sig
      },
      config.hmacSecret,
      nowMs
    )

    if (!verification.ok) {
      return wantsJson
        ? c.json({ error: verification.reason }, 403)
        : c.html(renderModErrorPage(verification.reason), 403)
    }

    const { params } = verification

    if (params.action === 'delete') {
      const updated = store.softDeleteComment(params.id!, nowMs)
      const targetSlug = params.slug || updated?.slug || ''
      if (wantsJson) {
        return c.json({ ok: true, action: 'delete', id: params.id, deleted: Boolean(updated) })
      }
      return c.html(
        renderModResultPage({
          heading: 'Note deleted',
          detail: updated
            ? `Removed note from ${updated.author_name}.`
            : 'That note was already removed or not found.',
          slug: targetSlug,
          siteBaseUrl: config.siteBaseUrl
        })
      )
    }

    if (params.action === 'block') {
      const { comment, ipBlocked } = store.deleteAndBlockIp(params.id!, nowMs)
      const targetSlug = params.slug || comment?.slug || ''
      if (wantsJson) {
        return c.json({
          ok: true,
          action: 'block',
          id: params.id,
          deleted: Boolean(comment),
          ipBlocked
        })
      }
      return c.html(
        renderModResultPage({
          heading: 'Note deleted & IP blocked',
          detail: comment
            ? `Removed note from ${comment.author_name}${ipBlocked ? ' and blocked its hashed IP.' : '.'}`
            : 'Note record was not found.',
          slug: targetSlug,
          siteBaseUrl: config.siteBaseUrl
        })
      )
    }

    if (params.action === 'reply') {
      const parent = params.id ? store.getById(params.id) : null
      const targetSlug = params.slug || parent?.slug || ''
      if (!isValidSlug(targetSlug, config)) {
        return wantsJson
          ? c.json({ error: 'Invalid target page slug.' }, 400)
          : c.html(renderModErrorPage('Invalid target page slug.'), 400)
      }

      const rawBody = (fields.body || '').replace(/\r\n?/g, '\n').trim()
      if (rawBody.length < 1 || rawBody.length > 2000) {
        return wantsJson
          ? c.json({ error: 'Reply body must be 1–2,000 characters.' }, 400)
          : c.html(renderModErrorPage('Reply body must be between 1 and 2,000 characters.'), 400)
      }
      if (RAW_HTML_TAG_RE.test(rawBody)) {
        return wantsJson
          ? c.json({ error: 'Plain text only — HTML tags are not allowed.' }, 400)
          : c.html(renderModErrorPage('Plain text only — HTML tags are not allowed.'), 400)
      }

      const created = store.insertComment({
        slug: targetSlug,
        authorName: AUTHOR_DISPLAY_NAME,
        body: rawBody,
        isAuthor: true,
        ipHash: null,
        nowMs
      })

      if (wantsJson) {
        return c.json({ ok: true, action: 'reply', comment: created }, 201)
      }
      return c.html(
        renderModResultPage({
          heading: 'Author reply published',
          detail: `Published on ${targetSlug} with verified AUTHOR badge.`,
          slug: targetSlug,
          siteBaseUrl: config.siteBaseUrl
        }),
        201
      )
    }

    // action === 'pause'
    const postingPaused = store.togglePostingPaused()
    if (wantsJson) {
      return c.json({ ok: true, action: 'pause', postingPaused })
    }

    const nextExp = Math.floor(nowMs / 1000) + MOD_LINK_TTL_SECONDS
    const nextParams = { action: 'pause' as const, id: '', slug: '', exp: nextExp }
    const nextSig = signModParams(nextParams, config.hmacSecret)
    const toggleAgainForm = `<form method="POST" action="/mod">
      <input type="hidden" name="action" value="pause">
      <input type="hidden" name="id" value="">
      <input type="hidden" name="slug" value="">
      <input type="hidden" name="exp" value="${nextExp}">
      <input type="hidden" name="sig" value="${nextSig}">
      <button type="submit" class="btn ${postingPaused ? 'btn-accent' : 'btn-danger'}">
        ${postingPaused ? 'Resume Public Posting' : 'Pause Public Posting'}
      </button>
    </form>`

    return c.html(
      renderModResultPage({
        heading: postingPaused ? 'Public posting paused' : 'Public posting resumed',
        detail: postingPaused
          ? 'New guest comments now return 503 until resumed. Existing live notes remain visible.'
          : 'Readers can post notes on Radar cards and Field Notes again.',
        siteBaseUrl: config.siteBaseUrl,
        followUpFormHtml: toggleAgainForm
      })
    )
  })

  // GET /admin — protected by Bearer ADMIN_TOKEN or ?token=ADMIN_TOKEN
  app.get('/admin', c => {
    applyNoStoreSecurityHeaders(c)
    const token = extractBearerToken(c) || c.req.query('token') || ''
    if (!config.adminToken || !safeCompareToken(token, config.adminToken)) {
      return c.html(renderModErrorPage('Valid ADMIN_TOKEN required.'), 403)
    }

    const nowMs = nowFn()
    const exp = Math.floor(nowMs / 1000) + MOD_LINK_TTL_SECONDS
    const serviceBaseUrl = resolveServiceBaseUrl(c, config)

    const pauseParams = { action: 'pause' as const, id: '', slug: '', exp }
    const pauseSig = signModParams(pauseParams, config.hmacSecret)

    // Use a dedicated HMAC over admin-reply session exp so admin composer can target any valid slug
    const adminReplyParams = { action: 'reply' as const, id: 'admin-composer', slug: '', exp }
    const adminReplySig = signModParams(adminReplyParams, config.hmacSecret)

    const recentRows = store.listRecentLive(30)
    const recentComments = recentRows.map(row => ({
      row,
      deleteUrl: buildSignedModUrl(
        serviceBaseUrl,
        { action: 'delete', id: row.id, slug: row.slug, exp },
        config.hmacSecret,
        nowMs
      ),
      blockUrl: buildSignedModUrl(
        serviceBaseUrl,
        { action: 'block', id: row.id, slug: row.slug, exp },
        config.hmacSecret,
        nowMs
      ),
      replyUrl: buildSignedModUrl(
        serviceBaseUrl,
        { action: 'reply', id: row.id, slug: row.slug, exp },
        config.hmacSecret,
        nowMs
      )
    }))

    return c.html(
      renderAdminPage({
        postingPaused: store.isPostingPaused(),
        recentComments,
        pauseForm: { params: pauseParams, sig: pauseSig },
        replyForm: { params: adminReplyParams, sig: adminReplySig },
        siteBaseUrl: config.siteBaseUrl
      })
    )
  })

  // POST /admin/reply — posts an author note from the /admin composer
  app.post('/admin/reply', async c => {
    applyNoStoreSecurityHeaders(c)
    const nowMs = nowFn()
    const formData = await c.req.parseBody()
    const exp = typeof formData.exp === 'string' ? formData.exp : ''
    const sig = typeof formData.sig === 'string' ? formData.sig : ''
    const slug = typeof formData.slug === 'string' ? formData.slug.trim() : ''
    const rawBody = typeof formData.body === 'string' ? formData.body.replace(/\r\n?/g, '\n').trim() : ''

    const verified = verifyModParams(
      { action: 'reply', id: 'admin-composer', slug: '', exp, sig },
      config.hmacSecret,
      nowMs
    )
    if (!verified.ok) {
      return c.html(renderModErrorPage(verified.reason), 403)
    }
    if (!isValidSlug(slug, config)) {
      return c.html(renderModErrorPage('Invalid page slug (expected /blog/*.html or /radar/*.html).'), 400)
    }
    if (rawBody.length < 1 || rawBody.length > 2000 || RAW_HTML_TAG_RE.test(rawBody)) {
      return c.html(renderModErrorPage('Plain text note of 1–2,000 characters required.'), 400)
    }

    store.insertComment({
      slug,
      authorName: AUTHOR_DISPLAY_NAME,
      body: rawBody,
      isAuthor: true,
      ipHash: null,
      nowMs
    })

    return c.html(
      renderModResultPage({
        heading: 'Author note published',
        detail: `Published on ${slug} with verified AUTHOR badge.`,
        slug,
        siteBaseUrl: config.siteBaseUrl
      }),
      201
    )
  })

  // GET /admin/backup — Bearer ADMIN_TOKEN SQLite snapshot using VACUUM INTO
  app.get('/admin/backup', async c => {
    applyNoStoreSecurityHeaders(c)
    const bearer = extractBearerToken(c)
    if (!config.adminToken || !safeCompareToken(bearer, config.adminToken)) {
      return c.json({ error: 'Unauthorized.' }, 403)
    }

    const tempDir = await mkdtemp(join(tmpdir(), 'rpp-comments-backup-'))
    const snapshotPath = join(tempDir, 'comments-backup.sqlite')
    try {
      store.vacuumInto(snapshotPath)
      const bytes = await readFile(snapshotPath)
      const dateTag = new Date(nowFn()).toISOString().slice(0, 10)
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.sqlite3',
          'Content-Disposition': `attachment; filename="comments-backup-${dateTag}.sqlite"`,
          'Content-Length': String(bytes.byteLength),
          'Cache-Control': 'no-store'
        }
      })
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  return app
}
