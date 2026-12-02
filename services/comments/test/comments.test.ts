import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, it } from 'node:test'
import {
  buildSignedModUrl,
  CommentsStore,
  createCommentsApp,
  ensureStorageReady,
  resolveConfig
} from '../dist/index.js'

const TEST_SECRET = 'test-hmac-secret-0123456789abcdef0123456789abcdef'
const TEST_ADMIN_TOKEN = 'test-admin-token-abcdef0123456789'

interface Harness {
  app: ReturnType<typeof createCommentsApp>
  store: CommentsStore
  telegramCalls: Array<{ url: string; body: Record<string, unknown> }>
  advanceClock: (ms: number) => void
  getNow: () => number
  cleanup: () => Promise<void>
}

async function createHarness(envOverrides: NodeJS.ProcessEnv = {}): Promise<Harness> {
  const tempDir = await mkdtemp(join(tmpdir(), 'rpp-comments-test-'))
  const dbPath = join(tempDir, 'comments.sqlite')
  let nowMs = Date.parse('2026-12-01T18:00:00.000Z')

  const config = resolveConfig({
    NODE_ENV: 'production',
    COMMENTS_DB_PATH: dbPath,
    ALLOW_EPHEMERAL_DB: 'false',
    ALLOWED_ORIGIN: 'https://reubenpeterpaul.com',
    SITE_BASE_URL: 'https://reubenpeterpaul.com',
    PUBLIC_BASE_URL: 'https://comments.reubenpeterpaul.com',
    HMAC_SECRET: TEST_SECRET,
    ADMIN_TOKEN: TEST_ADMIN_TOKEN,
    TELEGRAM_BOT_TOKEN: '123456:TEST_BOT_TOKEN',
    TELEGRAM_CHAT_ID: '99887766',
    ...envOverrides
  })

  ensureStorageReady(config)
  const store = new CommentsStore(config.dbPath)
  const telegramCalls: Array<{ url: string; body: Record<string, unknown> }> = []

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
    telegramCalls.push({ url, body })
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  }

  const app = createCommentsApp({
    config,
    store,
    nowFn: () => nowMs,
    fetchImpl
  })

  return {
    app,
    store,
    telegramCalls,
    advanceClock(ms: number) {
      nowMs += ms
    },
    getNow: () => nowMs,
    async cleanup() {
      store.close()
      await rm(tempDir, { recursive: true, force: true })
    }
  }
}

async function postGuestComment(
  h: Harness,
  payload: Record<string, unknown>,
  headers: Record<string, string> = {}
): Promise<Response> {
  return h.app.request('https://comments.reubenpeterpaul.com/comments', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://reubenpeterpaul.com',
      'X-Forwarded-For': '203.0.113.42',
      ...headers
    },
    body: JSON.stringify({
      slug: '/blog/20261126-orca-bots-on-our-behalf.html',
      authorName: 'Maya Chen',
      body: 'Sharp framing on credential ambient scope.',
      website: '',
      openedAtMs: h.getNow() - 5_000,
      ...payload
    })
  })
}

describe('services/comments', () => {
  it('enforces Railway production volume guard when directory is missing', async () => {
    const missingDirConfig = resolveConfig({
      NODE_ENV: 'production',
      COMMENTS_DB_PATH: '/nonexistent-railway-volume-xyz/comments.sqlite',
      HMAC_SECRET: TEST_SECRET
    })

    assert.throws(
      () => ensureStorageReady(missingDirConfig),
      /Refusing to start in production: persistent volume directory/
    )

    assert.throws(
      () =>
        resolveConfig({
          NODE_ENV: 'production',
          COMMENTS_DB_PATH: '/tmp/x.sqlite',
          HMAC_SECRET: ''
        }),
      /HMAC_SECRET environment variable must be set/
    )

    // ALLOW_EPHEMERAL_DB=true permits ephemeral directory creation when explicitly requested
    const tempDir = await mkdtemp(join(tmpdir(), 'rpp-ephemeral-ok-'))
    try {
      const ephemeralConfig = resolveConfig({
        NODE_ENV: 'production',
        COMMENTS_DB_PATH: join(tempDir, 'nested', 'comments.sqlite'),
        ALLOW_EPHEMERAL_DB: 'true',
        HMAC_SECRET: TEST_SECRET
      })
      ensureStorageReady(ephemeralConfig)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('serves /healthz, validates slugs, publishes comments chronologically, and sends Telegram alerts without storing raw IPs', async () => {
    const h = await createHarness()
    try {
      const healthRes = await h.app.request('https://comments.reubenpeterpaul.com/healthz')
      assert.equal(healthRes.status, 200)
      assert.deepEqual(await healthRes.json(), { ok: true, postingPaused: false })

      // Reject invalid slugs and /blog/404.html
      for (const badSlug of [
        '',
        '/',
        '/index.html',
        '/blog/404.html',
        '/projects/termco-py.html',
        '/blog/../secret.html',
        '/blog/UPPERCASE.html'
      ]) {
        const res = await h.app.request(
          `https://comments.reubenpeterpaul.com/comments?slug=${encodeURIComponent(badSlug)}`
        )
        assert.equal(res.status, 400, `Expected 400 for invalid slug "${badSlug}"`)
      }

      // First guest comment with 1 reference URL allowed
      const post1 = await postGuestComment(
        h,
        {
          authorName: 'Devon Patel',
          body: 'Line one.\r\nSee https://basecamp.com/shapeup for context.'
        },
        { 'X-Forwarded-For': '198.51.100.10' }
      )
      assert.equal(post1.status, 201)
      assert.equal(post1.headers.get('Access-Control-Allow-Origin'), 'https://reubenpeterpaul.com')
      const post1Json = (await post1.json()) as { comment: Record<string, unknown> }
      assert.equal(post1Json.comment.authorName, 'Devon Patel')
      assert.equal(post1Json.comment.body, 'Line one.\nSee https://basecamp.com/shapeup for context.')
      assert.equal(post1Json.comment.isAuthor, false)

      h.advanceClock(15_000)

      // Second guest comment
      const post2 = await postGuestComment(
        h,
        {
          authorName: 'Samira K.',
          body: 'Agreed on externalized state.'
        },
        { 'X-Forwarded-For': '198.51.100.11' }
      )
      assert.equal(post2.status, 201)

      // Verify chronological ASC ordering on GET /comments
      const listRes = await h.app.request(
        'https://comments.reubenpeterpaul.com/comments?slug=/blog/20261126-orca-bots-on-our-behalf.html',
        { headers: { Origin: 'https://reubenpeterpaul.com' } }
      )
      assert.equal(listRes.status, 200)
      const listJson = (await listRes.json()) as {
        slug: string
        postingPaused: boolean
        comments: Array<{ authorName: string; isAuthor: boolean }>
      }
      assert.equal(listJson.slug, '/blog/20261126-orca-bots-on-our-behalf.html')
      assert.equal(listJson.postingPaused, false)
      assert.deepEqual(
        listJson.comments.map(c => c.authorName),
        ['Devon Patel', 'Samira K.']
      )

      // Verify Telegram alert fired twice with signed /mod links
      assert.equal(h.telegramCalls.length, 2)
      const alertText = String(h.telegramCalls[0].body.text)
      assert(alertText.includes('Devon Patel'))
      assert(alertText.includes('action=delete'))
      assert(alertText.includes('action=block'))
      assert(alertText.includes('action=reply'))
      assert(alertText.includes('action=pause'))

      // Verify raw visitor IP is never stored anywhere in SQLite
      const storedRow = h.store.getById(String(post1Json.comment.id))
      assert(storedRow)
      assert(storedRow.ip_hash && storedRow.ip_hash.length === 64)
      assert(!storedRow.ip_hash.includes('198.51.100.10'))
    } finally {
      await h.cleanup()
    }
  })

  it('enforces untrusted Origin, honeypot silent drop, dwell, reserved names, HTML tags, 2+ URLs, and per-IP rate limits', async () => {
    const h = await createHarness()
    try {
      // 1. Untrusted or missing Origin in production -> 403
      const noOriginRes = await h.app.request('https://comments.reubenpeterpaul.com/comments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: '/blog/20261126-orca-bots-on-our-behalf.html',
          authorName: 'Guest',
          body: 'Hello',
          openedAtMs: h.getNow() - 5_000
        })
      })
      assert.equal(noOriginRes.status, 403)

      const wrongOriginRes = await postGuestComment(
        h,
        {},
        { Origin: 'https://evil.example.com' }
      )
      assert.equal(wrongOriginRes.status, 403)

      // 2. Honeypot non-empty -> 202 silent drop, zero DB insert, zero Telegram alert
      const hpRes = await postGuestComment(h, { website: 'https://spam-bot.biz' })
      assert.equal(hpRes.status, 202)
      assert.deepEqual(await hpRes.json(), { ok: true, ignored: true })
      assert.equal(
        h.store.listLiveBySlug('/blog/20261126-orca-bots-on-our-behalf.html').length,
        0
      )
      assert.equal(h.telegramCalls.length, 0)

      // 3. Minimum dwell < 3000ms or > 24h -> 400
      const fastRes = await postGuestComment(h, { openedAtMs: h.getNow() - 1_200 })
      assert.equal(fastRes.status, 400)
      const staleRes = await postGuestComment(h, {
        openedAtMs: h.getNow() - (25 * 60 * 60 * 1_000)
      })
      assert.equal(staleRes.status, 400)

      // 4. Reserved author names -> 400
      for (const reserved of [
        'Reuben',
        'reuben peter-paul',
        'Reuben PeterPaul',
        'scaryPonens',
        'Author'
      ]) {
        const res = await postGuestComment(h, { authorName: reserved })
        assert.equal(res.status, 400, `Expected 400 for reserved name "${reserved}"`)
        const json = (await res.json()) as { error: string }
        assert.equal(json.error, 'That name is reserved for the author.')
      }

      // 5. Raw HTML tags -> 400
      const htmlRes = await postGuestComment(h, {
        body: 'Testing <script>alert(1)</script> injection'
      })
      assert.equal(htmlRes.status, 400)

      // 6. 2+ URLs -> 400
      const linkSpamRes = await postGuestComment(h, {
        body: 'Check https://one.example.com and www.two.example.com right now!'
      })
      assert.equal(linkSpamRes.status, 400)
      assert.deepEqual(await linkSpamRes.json(), {
        error: 'Plain text only — at most one link per note.'
      })

      // 7. Per-IP rate limit: 3 allowed in 60s, 4th gets 429
      const rateIp = { 'X-Forwarded-For': '192.0.2.77' }
      for (let i = 1; i <= 3; i++) {
        const okRes = await postGuestComment(h, { body: `Valid note #${i}` }, rateIp)
        assert.equal(okRes.status, 201)
        h.advanceClock(5_000)
      }
      const fourthInMin = await postGuestComment(h, { body: 'Fourth in 60s' }, rateIp)
      assert.equal(fourthInMin.status, 429)

      // Advance past 60s window and post 7 more (reaching 10 in the hour), then 11th in hour gets 429
      h.advanceClock(65_000)
      for (let i = 4; i <= 10; i++) {
        const okRes = await postGuestComment(h, { body: `Valid note #${i}` }, rateIp)
        assert.equal(okRes.status, 201)
        h.advanceClock(25_000)
      }
      const eleventhInHour = await postGuestComment(h, { body: 'Eleventh in 1h' }, rateIp)
      assert.equal(eleventhInHour.status, 429)
    } finally {
      await h.cleanup()
    }
  })

  it('guarantees GET /mod never mutates state and executes HMAC-verified Delete, Block IP, Author Reply, Pause/Resume, and Backup', async () => {
    const h = await createHarness()
    try {
      const slug = '/radar/anthropic-encryption-rumor.html'
      const guestRes = await postGuestComment(
        h,
        {
          slug,
          authorName: 'Alex Rivera',
          body: 'Worth comparing against lattice NIST parameters.'
        },
        { 'X-Forwarded-For': '203.0.113.88' }
      )
      assert.equal(guestRes.status, 201)
      const { comment: guestComment } = (await guestRes.json()) as {
        comment: { id: string; authorName: string }
      }

      const deleteUrl = buildSignedModUrl(
        'https://comments.reubenpeterpaul.com',
        { action: 'delete', id: guestComment.id, slug },
        TEST_SECRET,
        h.getNow()
      )
      const blockUrl = buildSignedModUrl(
        'https://comments.reubenpeterpaul.com',
        { action: 'block', id: guestComment.id, slug },
        TEST_SECRET,
        h.getNow()
      )
      const replyUrl = buildSignedModUrl(
        'https://comments.reubenpeterpaul.com',
        { action: 'reply', id: guestComment.id, slug },
        TEST_SECRET,
        h.getNow()
      )
      const pauseUrl = buildSignedModUrl(
        'https://comments.reubenpeterpaul.com',
        { action: 'pause' },
        TEST_SECRET,
        h.getNow()
      )

      // 1. Simulate Telegram link-preview bot crawling ALL FOUR GET /mod URLs!
      for (const url of [deleteUrl, blockUrl, replyUrl, pauseUrl]) {
        const getRes = await h.app.request(url)
        assert.equal(getRes.status, 200)
        const html = await getRes.text()
        assert(html.includes('<form method="POST" action="/mod">'))
      }
      // Verify reply page prefilled @Alex Rivera
      const replyPageHtml = await (await h.app.request(replyUrl)).text()
      assert(replyPageHtml.includes('@Alex Rivera '))

      // Verify ZERO state changed after GET /mod crawls!
      assert.equal(h.store.isPostingPaused(), false)
      assert.equal(h.store.listLiveBySlug(slug).length, 1)

      // 2. Reject tampered and expired HMAC signatures on GET and POST
      const tamperedUrl = deleteUrl.replace(/sig=[0-9a-f]{4}/, 'sig=ffff')
      assert.equal((await h.app.request(tamperedUrl)).status, 403)

      const expiredUrl = buildSignedModUrl(
        'https://comments.reubenpeterpaul.com',
        {
          action: 'delete',
          id: guestComment.id,
          slug,
          exp: Math.floor(h.getNow() / 1000) - 10
        },
        TEST_SECRET,
        h.getNow()
      )
      assert.equal((await h.app.request(expiredUrl)).status, 403)

      // 3. POST /mod Reply as Reuben (bypasses reserved name & dwell!)
      const parsedReply = new URL(replyUrl)
      const replyForm = new URLSearchParams(parsedReply.searchParams)
      replyForm.set('body', '@Alex Rivera Good catch — Kyber-768 stays untouched.')
      const postReplyRes = await h.app.request('https://comments.reubenpeterpaul.com/mod', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: replyForm.toString()
      })
      assert.equal(postReplyRes.status, 201)

      const afterReply = h.store.listLiveBySlug(slug)
      assert.equal(afterReply.length, 2)
      assert.equal(afterReply[1].authorName, 'Reuben Peter-Paul')
      assert.equal(afterReply[1].isAuthor, true)

      // 4. POST /mod Pause -> guest POST returns 503 -> POST /mod Resume -> guest POST works again
      const pauseParams = new URL(pauseUrl).searchParams
      const pausePostRes = await h.app.request('https://comments.reubenpeterpaul.com/mod', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(pauseParams).toString()
      })
      assert.equal(pausePostRes.status, 200)
      assert.equal(h.store.isPostingPaused(), true)

      const whilePausedRes = await postGuestComment(
        h,
        { slug, body: 'Blocked while paused' },
        { 'X-Forwarded-For': '203.0.113.99' }
      )
      assert.equal(whilePausedRes.status, 503)

      const resumePostRes = await h.app.request('https://comments.reubenpeterpaul.com/mod', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(pauseParams).toString()
      })
      assert.equal(resumePostRes.status, 200)
      assert.equal(h.store.isPostingPaused(), false)

      // 5. POST /mod Delete on a separate spam comment, and Block IP on guestComment
      const spamRes = await postGuestComment(
        h,
        { slug, authorName: 'Temp Poster', body: 'Temporary note' },
        { 'X-Forwarded-For': '203.0.113.55' }
      )
      const { comment: tempComment } = (await spamRes.json()) as { comment: { id: string } }
      const tempDeleteUrl = buildSignedModUrl(
        'https://comments.reubenpeterpaul.com',
        { action: 'delete', id: tempComment.id, slug },
        TEST_SECRET,
        h.getNow()
      )
      const delPostRes = await h.app.request('https://comments.reubenpeterpaul.com/mod', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(new URL(tempDeleteUrl).searchParams).toString()
      })
      assert.equal(delPostRes.status, 200)
      assert.equal(h.store.getById(tempComment.id)?.status, 'deleted')

      // Block IP of guestComment ('203.0.113.88')
      const blockPostRes = await h.app.request('https://comments.reubenpeterpaul.com/mod', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(new URL(blockUrl).searchParams).toString()
      })
      assert.equal(blockPostRes.status, 200)
      assert.equal(h.store.getById(guestComment.id)?.status, 'deleted')

      const alertsBeforeBlockedAttempt = h.telegramCalls.length
      const blockedRetry = await postGuestComment(
        h,
        { slug, body: 'Trying again from blocked IP' },
        { 'X-Forwarded-For': '203.0.113.88' }
      )
      assert.equal(blockedRetry.status, 403)
      assert.equal(h.telegramCalls.length, alertsBeforeBlockedAttempt)

      // Only Reuben's author reply remains live on the slug
      const remaining = h.store.listLiveBySlug(slug)
      assert.equal(remaining.length, 1)
      assert.equal(remaining[0].isAuthor, true)

      // 6. Verify /admin and /admin/backup (VACUUM INTO valid SQLite database)
      assert.equal(
        (await h.app.request('https://comments.reubenpeterpaul.com/admin')).status,
        403
      )
      const adminOk = await h.app.request(
        `https://comments.reubenpeterpaul.com/admin?token=${TEST_ADMIN_TOKEN}`
      )
      assert.equal(adminOk.status, 200)

      assert.equal(
        (await h.app.request('https://comments.reubenpeterpaul.com/admin/backup')).status,
        403
      )
      const backupRes = await h.app.request(
        'https://comments.reubenpeterpaul.com/admin/backup',
        { headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` } }
      )
      assert.equal(backupRes.status, 200)
      assert.equal(backupRes.headers.get('Content-Type'), 'application/vnd.sqlite3')

      const backupBytes = new Uint8Array(await backupRes.arrayBuffer())
      const verifyDir = await mkdtemp(join(tmpdir(), 'rpp-verify-backup-'))
      try {
        const verifyPath = join(verifyDir, 'restored.sqlite')
        await writeFile(verifyPath, backupBytes)
        const restoredDb = new DatabaseSync(verifyPath)
        const liveCount = restoredDb
          .prepare("SELECT COUNT(*) AS cnt FROM comments WHERE status = 'live'")
          .get() as { cnt: number | bigint }
        assert.equal(Number(liveCount.cnt), 1)
        restoredDb.close()
      } finally {
        await rm(verifyDir, { recursive: true, force: true })
      }
    } finally {
      await h.cleanup()
    }
  })
})
