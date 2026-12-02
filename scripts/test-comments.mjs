#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import * as cheerio from 'cheerio'
import { chromium } from 'playwright'
import { parseAst } from 'rollup/parseAst'
import {
  projectRoot,
  injectCommentsSection
} from './lib/content-utils.js'
import { parseThoughts, generateHTML as generateThoughtHTML } from './build-thoughts.js'
import { parseRadar } from './build-radar.js'

const execFileAsync = promisify(execFile)

async function collectFilesRecursive(dir) {
  const out = []
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await collectFilesRecursive(full)))
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

function startStaticServer(rootDir) {
  const resolvedRoot = resolve(rootDir)
  const mimeByExt = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2'
  }

  const server = createServer(async (req, res) => {
    try {
      const urlPath = (req.url || '/').split('?')[0].split('#')[0]
      const relPath = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '')
      const filePath = resolve(resolvedRoot, relPath)
      if (!filePath.startsWith(resolvedRoot + sep) && filePath !== resolvedRoot) {
        res.writeHead(403).end('Forbidden')
        return
      }
      const data = await readFile(filePath)
      const ext = extname(filePath).toLowerCase()
      res.writeHead(200, {
        'Content-Type': mimeByExt[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      })
      res.end(data)
    } catch {
      res.writeHead(404).end('Not found')
    }
  })

  return new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolvePromise({
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise(r => server.close(() => r()))
      })
    })
  })
}

async function ensureCommentsServiceBuilt() {
  const serviceDir = join(projectRoot, 'services', 'comments')
  await execFileAsync('npm', ['run', 'build'], { cwd: serviceDir })
  return import(join(serviceDir, 'dist', 'index.js'))
}

async function startEphemeralCommentsService(serviceMod, dbPath, hmacSecret) {
  return serviceMod.startCommentsServerAsync({
    NODE_ENV: 'development',
    HOST: '127.0.0.1',
    PORT: '0',
    POW_BITS: '0',
    COMMENTS_DB_PATH: dbPath,
    ALLOWED_ORIGIN: 'https://reubenpeterpaul.com',
    SITE_BASE_URL: 'https://reubenpeterpaul.com',
    HMAC_SECRET: hmacSecret,
    ADMIN_TOKEN: 'e2e-admin-token-0123456789',
    BOT_API_TOKEN: 'e2e-bot-token-0123456789'
  })
}

async function main() {
  const distDir = join(projectRoot, 'dist')
  const publicDir = join(projectRoot, 'public')
  const originalApiEnv = process.env.COMMENTS_API_URL || ''

  // Build with default (empty) COMMENTS_API_URL first to test static output & localhost preview mode
  await execFileAsync('npm', ['run', 'build'], {
    cwd: projectRoot,
    env: { ...process.env, COMMENTS_API_URL: '' }
  })

  console.log('1. Verifying zero giscus references remain anywhere in dist/ or public/...')
  const allDistFiles = await collectFilesRecursive(distDir)
  const textExts = new Set(['.html', '.js', '.css', '.json', '.xml', '.txt'])
  for (const f of allDistFiles) {
    if (!textExts.has(extname(f).toLowerCase())) continue
    const content = await readFile(f, 'utf-8')
    assert(!/giscus/i.test(content), `Found forbidden giscus reference in ${f}`)
  }
  console.log(`   ✓ Checked ${allDistFiles.length} built files — zero giscus references`)

  console.log('2. Verifying data-comments-section + data-nosnippet injection on listed /blog & /radar pages and strict exclusion elsewhere...')
  const [thoughts, radarItems] = await Promise.all([parseThoughts(), parseRadar()])
  const listedThoughts = thoughts.filter(
    e => !e.draft && !e.archived && !e.unlisted && !e.external_url && e.filename
  )
  const publishedRadar = radarItems.filter(i => !i.draft)

  assert(listedThoughts.length >= 3, 'Expected >= 3 listed Field Notes')
  assert(publishedRadar.length >= 5, 'Expected >= 5 published Radar pages')

  for (const entry of listedThoughts) {
    for (const root of [distDir, publicDir]) {
      const htmlPath = join(root, 'blog', entry.filename)
      const html = await readFile(htmlPath, 'utf-8')
      const $ = cheerio.load(html)
      const sec = $('[data-comments-section]')
      assert.equal(sec.length, 1, `Missing data-comments-section in ${htmlPath}`)
      assert(sec.attr('data-nosnippet') !== undefined, `Missing data-nosnippet in ${htmlPath}`)
      assert.equal(sec.attr('data-comments-slug'), `/blog/${entry.filename}`)
      assert(sec.attr('hidden') !== undefined, `data-comments-section must start hidden in ${htmlPath}`)
      assert.equal($('head style[data-entry-comments]').length, 1, `Missing comments style in ${htmlPath}`)
      const scriptEl = $('body script[data-entry-comments]')
      assert.equal(scriptEl.length, 1, `Missing comments script in ${htmlPath}`)
      parseAst(scriptEl.html())
    }
    if (entry.custom_html) {
      const rawSource = await readFile(entry.custom_html, 'utf-8')
      assert(
        !rawSource.includes('data-comments-section') && !rawSource.includes('data-entry-comments'),
        `Source file ${entry.custom_html} must never be mutated`
      )
    }
  }

  for (const item of publishedRadar) {
    for (const root of [distDir, publicDir]) {
      const htmlPath = join(root, 'radar', `${item.slug}.html`)
      const html = await readFile(htmlPath, 'utf-8')
      const $ = cheerio.load(html)
      const sec = $('[data-comments-section]')
      assert.equal(sec.length, 1, `Missing data-comments-section in ${htmlPath}`)
      assert(sec.attr('data-nosnippet') !== undefined, `Missing data-nosnippet in ${htmlPath}`)
      assert.equal(sec.attr('data-comments-slug'), item.permalink)
      assert(sec.attr('hidden') !== undefined, `data-comments-section must start hidden in ${htmlPath}`)
    }
    if (item.custom_html) {
      const rawSource = await readFile(item.custom_html, 'utf-8')
      assert(
        !rawSource.includes('data-comments-section') && !rawSource.includes('data-entry-comments'),
        `Source file ${item.custom_html} must never be mutated`
      )
    }
  }

  const excludedPaths = [
    join(distDir, 'index.html'),
    join(distDir, '404.html'),
    ...(await readdir(join(distDir, 'projects')))
      .filter(f => f.endsWith('.html'))
      .map(f => join(distDir, 'projects', f))
  ]
  for (const exPath of excludedPaths) {
    const html = await readFile(exPath, 'utf-8')
    assert(
      !html.includes('data-comments-section'),
      `Excluded page ${exPath} must NOT contain data-comments-section`
    )
  }

  const unlistedRaw = generateThoughtHTML('Unlisted Note', '<p>Body</p>', '', 'unlisted-note', {
    unlisted: true,
    filename: 'unlisted-note.html'
  })
  assert(!unlistedRaw.includes('data-comments-section'), 'Unlisted generateHTML must not contain comments')
  const listedMdHtml = injectCommentsSection(
    generateThoughtHTML('Listed Note', '<p>Body</p>', '', 'listed-note', {
      unlisted: false,
      filename: 'listed-note.html'
    }),
    { slug: '/blog/listed-note.html', apiUrl: 'https://comments.reubenpeterpaul.com' }
  )
  assert(listedMdHtml.includes('data-comments-section') && listedMdHtml.includes('data-nosnippet'))
  console.log(
    `   ✓ Verified ${listedThoughts.length} Field Notes + ${publishedRadar.length} Radar pages carry data-comments-section + data-nosnippet`
  )

  console.log('3. Running full-stack headless Chromium E2E against real services/comments SQLite WAL server...')
  const tempDir = await mkdtemp(join(tmpdir(), 'rpp-e2e-comments-'))
  const dbPath = join(tempDir, 'e2e-comments.sqlite')
  const hmacSecret = 'e2e-hmac-secret-0123456789abcdef0123456789abcdef'
  const serviceMod = await ensureCommentsServiceBuilt()

  let apiSrv = await startEphemeralCommentsService(serviceMod, dbPath, hmacSecret)
  let siteSrv = null
  let browser = null

  try {
    await execFileAsync('npm', ['run', 'build'], {
      cwd: projectRoot,
      env: { ...process.env, COMMENTS_API_URL: apiSrv.apiUrl }
    })

    siteSrv = await startStaticServer(distDir)
    browser = await chromium.launch({ headless: true })

    // 3a. Field Note (Gruvbox Dark): Guest comment + 1-URL quarantine check + GA4 event + Author reply + Screenshot
    const darkContext = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: 'dark'
    })
    await darkContext.addInitScript(() => {
      try {
        localStorage.setItem('darkMode', 'true')
      } catch {}
    })
    const blogPage = await darkContext.newPage()
    const blogErrors = []
    const gaRequests = []
    blogPage.on('pageerror', err => blogErrors.push(err.message))
    blogPage.on('request', req => {
      if (/googletagmanager\.com|google-analytics\.com/i.test(req.url())) {
        gaRequests.push(req.url())
      }
    })

    const blogSlug = '/blog/20261126-orca-bots-on-our-behalf.html'
    await blogPage.goto(`${siteSrv.baseUrl}${blogSlug}`, {
      waitUntil: 'networkidle'
    })
    const commentsSection = blogPage.locator('[data-comments-section]')
    await commentsSection.waitFor({ state: 'visible', timeout: 5000 })

    await blogPage.fill('input[name="authorName"]', 'Elena Rostova')
    await blogPage.fill(
      'textarea[name="body"]',
      'On utility jumpboxes, ambient SSH and cloud CLI credentials in the user shell are the exact boundary we had to split before running unattended jobs.'
    )

    // Satisfy server-signed formToken 3-second minimum dwell gate
    await blogPage.waitForTimeout(3150)
    await blogPage.click('[data-comments-submit]')

    const firstCommentItem = blogPage.locator('[data-comments-list] .entry-comment-item').first()
    await firstCommentItem.waitFor({ state: 'visible', timeout: 5000 })
    assert.equal(
      await firstCommentItem.locator('.entry-comment-author').textContent(),
      'Elena Rostova'
    )
    assert.equal(await blogPage.locator('[data-comments-count]').textContent(), '1')

    // Verify refreshed formToken + 1-URL hybrid quarantine notice in browser (202 held for review, not appended live)
    await blogPage.waitForTimeout(3150)
    await blogPage.fill('input[name="authorName"]', 'Tariq Hassan')
    await blogPage.fill(
      'textarea[name="body"]',
      'Related writeup on SSH agent forwarding: https://orca.dev/security'
    )
    await blogPage.click('[data-comments-submit]')
    await blogPage.waitForFunction(() => {
      const fb = document.querySelector('[data-comments-feedback]')
      return fb && !fb.hidden && /held briefly/i.test(fb.textContent || '')
    })
    // Count stays 1 because the 1-URL note is quarantined until approved
    assert.equal(await blogPage.locator('[data-comments-count]').textContent(), '1')

    const dataLayerEvents = await blogPage.evaluate(() =>
      Array.from(window.dataLayer || []).map(e => Array.from(e))
    )
    assert(
      dataLayerEvents.some(
        ev =>
          ev[0] === 'event' &&
          ev[1] === 'comment_submitted' &&
          ev[2]?.item_slug === blogSlug
      ),
      `Expected comment_submitted in window.dataLayer, got ${JSON.stringify(dataLayerEvents)}`
    )
    assert.equal(gaRequests.length, 0, 'Must make zero GA4 network requests on 127.0.0.1')
    assert.equal(blogErrors.length, 0, `Unexpected page errors: ${blogErrors.join('; ')}`)

    // Publish an author reply on the Field Note via signed /mod POST
    const blogCommentsInDb = apiSrv.store.listLiveBySlug(blogSlug)
    assert.equal(blogCommentsInDb.length, 1)
    const blogReplyUrl = serviceMod.buildSignedModUrl(
      apiSrv.apiUrl,
      {
        action: 'reply',
        id: blogCommentsInDb[0].id,
        slug: blogSlug
      },
      hmacSecret
    )
    const blogReplyForm = new URLSearchParams(new URL(blogReplyUrl).searchParams)
    blogReplyForm.set(
      'body',
      '@Elena Rostova Exactly — giving the bot its own UNIX account and explicit token allowlist makes that audit deterministic.'
    )
    const blogReplyRes = await fetch(`${apiSrv.apiUrl}/mod`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: blogReplyForm.toString()
    })
    assert.equal(blogReplyRes.status, 201)

    await blogPage.reload({ waitUntil: 'networkidle' })
    await blogPage.locator('[data-comments-list] .entry-comment-item.is-author').waitFor({
      state: 'visible',
      timeout: 5000
    })
    assert.equal(await blogPage.locator('[data-comments-count]').textContent(), '2')
    assert.equal(
      await blogPage.locator('.entry-comment-item.is-author .entry-comment-badge').textContent(),
      'AUTHOR'
    )

    await blogPage.evaluate(() => {
      const el = document.querySelector('[data-comments-section]')
      if (el) {
        const y = el.getBoundingClientRect().top + window.scrollY - 24
        window.scrollTo({ top: Math.max(0, y), behavior: 'instant' })
      }
    })
    await blogPage.waitForTimeout(100)
    await blogPage.screenshot({ path: '/tmp/comments-dark-blog.png' })
    await darkContext.close()
    console.log('   ✓ Verified Field Note formToken guest post, 1-URL quarantine notice, GA4 event, AUTHOR reply, & /tmp/comments-dark-blog.png')

    // 3b. Mobile /mod 1-tap moderation & Reply-as-Reuben card (390×844) + Warm Paper light Radar page
    const radarSlug = '/radar/anthropic-encryption-rumor.html'
    const seedFormToken = serviceMod.issueFormToken(
      {
        slug: radarSlug,
        ipHash: serviceMod.hashClientIp('127.0.0.1', hmacSecret),
        issuedAtMs: Date.now() - 6_000,
        powBits: 0
      },
      hmacSecret
    )
    const seedRadarGuest = await fetch(`${apiSrv.apiUrl}/comments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://127.0.0.1'
      },
      body: JSON.stringify({
        slug: radarSlug,
        authorName: 'Marcus Vance',
        body: 'Useful reality check — half my engineering group chat thought RSA-2048 had fallen over Thanksgiving.',
        website: '',
        formToken: seedFormToken,
        powNonce: ''
      })
    })
    assert.equal(seedRadarGuest.status, 201)
    const { comment: radarGuestComment } = await seedRadarGuest.json()

    const modReplyUrl = serviceMod.buildSignedModUrl(
      apiSrv.apiUrl,
      {
        action: 'reply',
        id: radarGuestComment.id,
        slug: radarSlug
      },
      hmacSecret
    )

    const mobileModContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      colorScheme: 'dark'
    })
    const modPage = await mobileModContext.newPage()
    await modPage.goto(modReplyUrl, { waitUntil: 'networkidle' })
    assert.equal(
      await modPage.locator('textarea[name="body"]').inputValue(),
      '@Marcus Vance '
    )
    assert.equal(apiSrv.store.listLiveBySlug(radarSlug).length, 1)

    await modPage.fill(
      'textarea[name="body"]',
      '@Marcus Vance Same here — reading the underlying lattice paper cleared up the rumor fast.'
    )
    await modPage.screenshot({ path: '/tmp/comments-mod-mobile.png' })

    await Promise.all([
      modPage.waitForNavigation({ waitUntil: 'networkidle' }),
      modPage.click('button[type="submit"]')
    ])
    assert((await modPage.locator('h1').textContent()).includes('Author reply published'))
    await mobileModContext.close()

    const lightContext = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: 'light'
    })
    await lightContext.addInitScript(() => {
      try {
        localStorage.setItem('darkMode', 'false')
      } catch {}
    })
    const radarPage = await lightContext.newPage()
    const radarErrors = []
    radarPage.on('pageerror', err => radarErrors.push(err.message))

    await radarPage.goto(`${siteSrv.baseUrl}${radarSlug}`, { waitUntil: 'networkidle' })
    const radarSection = radarPage.locator('[data-comments-section]')
    await radarSection.waitFor({ state: 'visible', timeout: 5000 })

    const radarItemsDom = radarPage.locator('[data-comments-list] .entry-comment-item')
    assert.equal(await radarItemsDom.count(), 2)
    assert.equal(
      await radarItemsDom.nth(0).locator('.entry-comment-author').textContent(),
      'Marcus Vance'
    )
    assert.equal(
      await radarItemsDom.nth(1).locator('.entry-comment-author').textContent(),
      'Reuben Peter-Paul'
    )
    assert.equal(
      await radarItemsDom.nth(1).locator('.entry-comment-badge').textContent(),
      'AUTHOR'
    )
    assert.equal(radarErrors.length, 0)

    await radarPage.evaluate(() => {
      const el = document.querySelector('[data-comments-section]')
      if (el) {
        const y = el.getBoundingClientRect().top + window.scrollY - 24
        window.scrollTo({ top: Math.max(0, y), behavior: 'instant' })
      }
    })
    await radarPage.waitForTimeout(100)
    await radarPage.screenshot({ path: '/tmp/comments-light-radar.png' })
    await lightContext.close()
    console.log('   ✓ Verified mobile /mod Reply-as-Reuben flow + Warm Paper Radar AUTHOR badge, captured /tmp/comments-mod-mobile.png & /tmp/comments-light-radar.png')

    // 3c. Stop services/comments server -> fresh page load keeps [data-comments-section] hidden with zero errors & intact footer
    await apiSrv.close()
    apiSrv = null

    const offlineContext = await browser.newContext({
      viewport: { width: 1280, height: 800 }
    })
    const offlinePage = await offlineContext.newPage()
    const offlineErrors = []
    offlinePage.on('pageerror', err => offlineErrors.push(err.message))

    await offlinePage.goto(`${siteSrv.baseUrl}${blogSlug}`, {
      waitUntil: 'networkidle'
    })
    const sectionDisplay = await offlinePage.evaluate(() => {
      const el = document.querySelector('[data-comments-section]')
      return el ? window.getComputedStyle(el).display : null
    })
    assert.equal(sectionDisplay, 'none', 'Comments section must remain display:none when API is down')
    assert.equal(offlineErrors.length, 0, `Expected zero page errors when API is down, got: ${offlineErrors.join('; ')}`)

    const footerVisible = await offlinePage.locator('footer').first().isVisible()
    assert.equal(footerVisible, true, 'Footer must remain visible when API is down')
    const footerText = await offlinePage.locator('footer').first().textContent()
    assert(
      /LinkedIn/i.test(footerText) && /email/i.test(footerText),
      'Reply on LinkedIn or by email footer must stay intact when API is down'
    )
    await offlineContext.close()
    console.log('   ✓ Verified graceful offline fallback: [data-comments-section] stays display:none with zero uncaught errors & intact footer')

    // 3d. Rebuild with empty COMMENTS_API_URL="" and verify localhost sessionStorage LOCAL PREVIEW mode
    await execFileAsync('npm', ['run', 'build'], {
      cwd: projectRoot,
      env: { ...process.env, COMMENTS_API_URL: '' }
    })
    const previewContext = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const previewPage = await previewContext.newPage()
    await previewPage.goto(`${siteSrv.baseUrl}${blogSlug}`, {
      waitUntil: 'networkidle'
    })
    await previewPage.locator('[data-comments-section]').waitFor({ state: 'visible', timeout: 5000 })
    assert.equal(
      await previewPage.locator('[data-comments-local-badge]').isVisible(),
      true,
      'LOCAL PREVIEW badge must be visible on localhost when COMMENTS_API_URL is empty'
    )
    await previewPage.fill('input[name="authorName"]', 'Local Tester')
    await previewPage.fill('textarea[name="body"]', 'Testing sessionStorage preview mode.')
    await previewPage.click('[data-comments-submit]')
    assert.equal(
      await previewPage.locator('[data-comments-list] .entry-comment-author').first().textContent(),
      'Local Tester'
    )
    await previewContext.close()
    console.log('   ✓ Verified localhost sessionStorage LOCAL PREVIEW mode when COMMENTS_API_URL is empty')

    for (const shot of [
      '/tmp/comments-dark-blog.png',
      '/tmp/comments-light-radar.png',
      '/tmp/comments-mod-mobile.png'
    ]) {
      const st = await stat(shot)
      assert(st.size > 10_000, `Expected crisp screenshot at ${shot}, got ${st.size} bytes`)
    }
  } finally {
    if (browser) await browser.close()
    if (siteSrv) await siteSrv.close()
    if (apiSrv) await apiSrv.close()
    await rm(tempDir, { recursive: true, force: true })

    await execFileAsync('npm', ['run', 'build'], {
      cwd: projectRoot,
      env: { ...process.env, COMMENTS_API_URL: originalApiEnv }
    })
  }

  console.log('\nAll reader comments build, E2E, moderation, quarantine, and fallback checks passed!')
}

await main()
