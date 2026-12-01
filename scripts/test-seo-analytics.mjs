#!/usr/bin/env node
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { access, readFile, readdir } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import vm from 'node:vm'
import * as cheerio from 'cheerio'
import { parseAst } from 'rollup/parseAst'
import { projectRoot, SITE_BASE, GA_MEASUREMENT_ID } from './lib/content-utils.js'
import { parseThoughts } from './build-thoughts.js'
import { parseRadar } from './build-radar.js'
import { parseProjects } from './build-projects.js'
import { collectSitemapEntries } from './build-sitemap.js'

const execFileAsync = promisify(execFile)
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function parsePngDimensions(buf) {
  assert(buf.length >= 24, `PNG buffer too small (${buf.length} bytes)`)
  assert(buf.subarray(0, 8).equals(PNG_SIGNATURE), 'Invalid PNG file signature')
  const chunkType = buf.subarray(12, 16).toString('ascii')
  assert.equal(chunkType, 'IHDR', `Expected IHDR chunk first, got ${chunkType}`)
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  return { width, height }
}

function wrapCheerioElement($, el) {
  if (!el) return null
  return {
    nodeType: 1,
    tagName: (el.tagName || '').toUpperCase(),
    id: $(el).attr('id') || '',
    getAttribute(name) {
      const val = $(el).attr(name)
      return val === undefined ? null : val
    },
    closest(selector) {
      const found = $(el).closest(selector)
      return found.length > 0 ? wrapCheerioElement($, found[0]) : null
    }
  }
}

function runGaScriptInSandbox(html, pageUrl) {
  const $ = cheerio.load(html)
  const gaScriptEl = $('head script[data-orca-ga4]')
  assert.equal(gaScriptEl.length, 1, `Expected 1 script[data-orca-ga4] for ${pageUrl}`)
  const scriptCode = gaScriptEl.html()

  const appendedScripts = []
  const networkCalls = []
  const listeners = []

  const loc = new URL(pageUrl)
  const locationObj = {
    href: loc.href,
    origin: loc.origin,
    protocol: loc.protocol,
    host: loc.host,
    hostname: loc.hostname,
    port: loc.port,
    pathname: loc.pathname,
    search: loc.search,
    hash: loc.hash
  }

  const headObj = {
    appendChild(node) {
      appendedScripts.push(node)
      if (node && node.src) {
        networkCalls.push(node.src)
      }
      return node
    }
  }

  const documentObj = {
    head: headObj,
    documentElement: headObj,
    createElement(tag) {
      return { tagName: String(tag).toUpperCase(), async: false, src: '' }
    },
    addEventListener(type, fn, capture) {
      listeners.push({ type, fn, capture: Boolean(capture) })
    }
  }

  const windowObj = {
    location: locationObj,
    document: documentObj,
    navigator: {
      sendBeacon(url) {
        networkCalls.push(String(url))
        return true
      }
    },
    fetch(url) {
      networkCalls.push(String(url))
      return Promise.resolve({ ok: true })
    }
  }
  windowObj.window = windowObj

  const context = vm.createContext({
    window: windowObj,
    document: documentObj,
    navigator: windowObj.navigator,
    fetch: windowObj.fetch,
    URL,
    Date
  })

  vm.runInContext(scriptCode, context, { filename: 'orca-ga4.js' })

  function clickSelector(selector, { asTextNode = false } = {}) {
    const match = $(selector).first()
    assert(match.length > 0, `Selector "${selector}" not found in ${pageUrl}`)
    const wrapped = wrapCheerioElement($, match[0])
    const target = asTextNode ? { nodeType: 3, parentElement: wrapped } : wrapped
    for (const l of listeners) {
      if (l.type === 'click') {
        l.fn({ target })
      }
    }
  }

  const events = () =>
    Array.from(windowObj.dataLayer || []).map(entry =>
      Array.from(entry).map(item =>
        item && typeof item === 'object' && !(item instanceof Date)
          ? JSON.parse(JSON.stringify(item))
          : item
      )
    )

  return {
    window: windowObj,
    appendedScripts,
    networkCalls,
    clickSelector,
    events
  }
}

function startStaticDistServer(distDir) {
  const resolvedDist = resolve(distDir)
  const mimeByExt = {
    '.html': 'text/html; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.png': 'image/png',
    '.json': 'application/json; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8'
  }

  const server = createServer(async (req, res) => {
    try {
      const urlPath = (req.url || '/').split('?')[0].split('#')[0]
      const relPath = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '')
      const filePath = resolve(resolvedDist, relPath)
      if (!filePath.startsWith(resolvedDist + sep) && filePath !== resolvedDist) {
        res.writeHead(403).end('Forbidden')
        return
      }
      const data = await readFile(filePath)
      const ext = extname(filePath).toLowerCase()
      res.writeHead(200, { 'Content-Type': mimeByExt[ext] || 'application/octet-stream' })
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

async function ensureBuiltDist() {
  try {
    await access(join(projectRoot, 'dist', 'index.html'))
    await access(join(projectRoot, 'dist', 'sitemap.xml'))
    await access(join(projectRoot, 'dist', 'og', 'home.png'))
  } catch {
    console.log('   (dist/ not yet built — running `npm run build` first...)')
    await execFileAsync('npm', ['run', 'build'], { cwd: projectRoot })
  }
}

async function main() {
  await ensureBuiltDist()

  const distDir = join(projectRoot, 'dist')
  const [thoughts, radarItems, projects] = await Promise.all([
    parseThoughts(),
    parseRadar(),
    parseProjects()
  ])

  const listedThoughts = thoughts.filter(
    e => !e.draft && !e.archived && !e.unlisted && !e.external_url && e.filename
  )
  const publishedRadar = radarItems.filter(i => !i.draft)
  const publishedProjects = projects.filter(p => !p.draft && !p.archived && !p.unlisted && p.filename)

  console.log('1. Verifying hostname-gated GA4 snippet across every built HTML file & source thought-sync safety...')
  const htmlFilesToCheck = [
    join(distDir, 'index.html'),
    ...(await readdir(join(distDir, 'blog')))
      .filter(f => f.endsWith('.html'))
      .map(f => join(distDir, 'blog', f)),
    ...(await readdir(join(distDir, 'radar')))
      .filter(f => f.endsWith('.html'))
      .map(f => join(distDir, 'radar', f)),
    ...(await readdir(join(distDir, 'projects')))
      .filter(f => f.endsWith('.html'))
      .map(f => join(distDir, 'projects', f))
  ]

  // Explicitly ensure all 3 custom_html Field Notes are present in dist/blog/
  for (const customSlug of [
    '20261124-orca-with-bots',
    '20261124-shape-pitch',
    '20261126-orca-bots-on-our-behalf'
  ]) {
    assert(
      htmlFilesToCheck.includes(join(distDir, 'blog', `${customSlug}.html`)),
      `Missing built custom_html Field Note: dist/blog/${customSlug}.html`
    )
    const rawSourceThought = await readFile(join(projectRoot, 'thoughts', `${customSlug}.html`), 'utf-8')
    assert(
      !rawSourceThought.includes('data-orca-ga4'),
      `thoughts/${customSlug}.html source file must stay untouched (no injected data-orca-ga4)`
    )
  }

  for (const htmlPath of htmlFilesToCheck) {
    const html = await readFile(htmlPath, 'utf-8')
    const $ = cheerio.load(html)

    assert.equal(
      $('script[src*="googletagmanager.com/gtag/js"]').length,
      0,
      `Found unconditional <script src="...googletagmanager.com/gtag/js..."> in ${htmlPath}`
    )
    const gaScripts = $('head script[data-orca-ga4]')
    assert.equal(gaScripts.length, 1, `Expected exactly 1 head script[data-orca-ga4] in ${htmlPath}`)

    const gaJs = gaScripts.html()
    assert(gaJs.includes(GA_MEASUREMENT_ID), `Missing ${GA_MEASUREMENT_ID} in ${htmlPath}`)
    assert(
      gaJs.includes("host === 'reubenpeterpaul.com' || host === 'www.reubenpeterpaul.com'"),
      `Missing hostname gate in ${htmlPath}`
    )
    parseAst(gaJs)

    // Ensure no other <script> in the document has an un-gated gtag('config', 'G-ZEZGNBEQJF')
    $('script:not([data-orca-ga4])').each((_, el) => {
      const code = $(el).html() || ''
      assert(
        !code.includes(GA_MEASUREMENT_ID),
        `Unexpected un-gated ${GA_MEASUREMENT_ID} script in ${htmlPath}`
      )
    })
  }
  console.log(`   ✓ All ${htmlFilesToCheck.length} built HTML pages carry gated data-orca-ga4 & zero unconditional gtag scripts`)

  console.log('2. Verifying 127.0.0.1 / localhost preview makes zero GA4 network calls & captures engagement events...')
  const srv = await startStaticDistServer(distDir)
  try {
    const [homeRes, blogRes, radarRes, projectRes] = await Promise.all([
      fetch(`${srv.baseUrl}/`),
      fetch(`${srv.baseUrl}/blog/20261126-orca-bots-on-our-behalf.html`),
      fetch(`${srv.baseUrl}/radar/coding-was-the-pickaxe.html`),
      fetch(`${srv.baseUrl}/projects/termco-py.html`)
    ])
    assert.equal(homeRes.status, 200)
    assert.equal(blogRes.status, 200)
    assert.equal(radarRes.status, 200)
    assert.equal(projectRes.status, 200)

    const [homeShellHtml, blogHtml, radarHtml, projectHtml] = await Promise.all([
      homeRes.text(),
      blogRes.text(),
      radarRes.text(),
      projectRes.text()
    ])

    // Synthesize rendered homepage body markup matching Radar.jsx + Contact.jsx inside index.html's #root
    const homeRenderedHtml = homeShellHtml.replace(
      '<div id="root"></div>',
      `<div id="root">
        <header class="hero-topbar-shell">
          <nav class="hero-nav">
            <a id="hero-gh" href="https://github.com/scaryponens" target="_blank" rel="noopener noreferrer">GitHub</a>
          </nav>
        </header>
        <main>
          <article id="radar-orca-with-bots" class="radar-item">
            <div class="radar-item-header">
              <a href="/radar/orca-with-bots.html" class="radar-title">Orca with bots</a>
              <a id="home-ext-pill" href="https://orca.dev/" target="_blank" rel="noopener noreferrer" class="radar-source radar-source-link">orca.dev<span>↗</span></a>
            </div>
            <div class="radar-meta">
              <button type="button" id="home-copy-btn" class="radar-copy-btn" data-item-slug="orca-with-bots">Copy link</button>
            </div>
          </article>
        </main>
        <footer class="site-footer" id="links">
          <p class="footer-prompt">
            Reply on <a id="home-li" href="https://www.linkedin.com/in/reubenpeterpaul/" target="_blank" rel="noopener noreferrer">LinkedIn</a>
            or by <a id="home-email" href="mailto:reuben.peterpaul@protonmail.com">email</a>.
          </p>
          <div class="footer-links">
            <a id="home-rss" href="/feed.xml">RSS</a>
            <a id="home-gh" href="https://github.com/scaryponens" target="_blank" rel="noopener noreferrer">GitHub</a>
          </div>
        </footer>
      </div>`
    )

    // 2a. Check 127.0.0.1 homepage
    const homeSim = runGaScriptInSandbox(homeRenderedHtml, `${srv.baseUrl}/`)
    assert.equal(homeSim.appendedScripts.length, 0, '127.0.0.1 homepage must not append gtag.js script')
    assert.equal(
      homeSim.networkCalls.filter(u => /googletagmanager\.com|google-analytics\.com/i.test(u)).length,
      0,
      '127.0.0.1 homepage must make zero GA4 network requests'
    )
    assert.equal(homeSim.events().length, 0, '127.0.0.1 homepage must not emit gtag config on load')

    homeSim.clickSelector('#home-copy-btn', { asTextNode: true })
    homeSim.clickSelector('#home-ext-pill')
    homeSim.clickSelector('#home-li')
    homeSim.clickSelector('#home-email')
    homeSim.clickSelector('#home-rss')
    homeSim.clickSelector('#home-gh')
    homeSim.clickSelector('#hero-gh') // Hero nav link should NOT fire external_source_click
    homeSim.clickSelector('.radar-title') // Internal link should NOT fire external_source_click

    assert.deepEqual(homeSim.events(), [
      ['event', 'copy_permalink', { item_slug: 'orca-with-bots', surface: 'home' }],
      [
        'event',
        'external_source_click',
        { destination_url: 'https://orca.dev/', source_domain: 'orca.dev', surface: 'home' }
      ],
      ['event', 'reply_click', { channel: 'linkedin', surface: 'home' }],
      ['event', 'reply_click', { channel: 'email', surface: 'home' }],
      ['event', 'reply_click', { channel: 'rss', surface: 'home' }],
      ['event', 'reply_click', { channel: 'github', surface: 'home' }]
    ])

    // 2b. Check 127.0.0.1 custom_html Field Note (/blog/20261126-orca-bots-on-our-behalf.html)
    const blogSim = runGaScriptInSandbox(
      blogHtml,
      `${srv.baseUrl}/blog/20261126-orca-bots-on-our-behalf.html`
    )
    assert.equal(blogSim.appendedScripts.length, 0, '127.0.0.1 Field Note must not append gtag.js script')
    assert.equal(blogSim.networkCalls.length, 0, '127.0.0.1 Field Note must make zero GA4 network requests')

    blogSim.clickSelector('a[href="https://github.com/scaryPonens/agent-skills"]')
    blogSim.clickSelector('footer a[href*="linkedin.com"]')
    blogSim.clickSelector('footer a[href^="mailto:"]')
    blogSim.clickSelector('footer a[href="/"]') // Internal footer back-link ignored

    assert.deepEqual(blogSim.events(), [
      [
        'event',
        'external_source_click',
        {
          destination_url: 'https://github.com/scaryPonens/agent-skills',
          source_domain: 'github.com',
          surface: 'blog'
        }
      ],
      ['event', 'reply_click', { channel: 'linkedin', surface: 'blog' }],
      ['event', 'reply_click', { channel: 'email', surface: 'blog' }]
    ])

    // 2c. Check standalone Radar page (/radar/coding-was-the-pickaxe.html) on LAN preview IP (10.0.0.130)
    const radarSim = runGaScriptInSandbox(
      radarHtml,
      'http://10.0.0.130:5173/radar/coding-was-the-pickaxe.html'
    )
    assert.equal(radarSim.appendedScripts.length, 0, 'LAN IP preview must not append gtag.js script')
    radarSim.clickSelector('#copy-permalink')
    radarSim.clickSelector('a.cta-primary')
    radarSim.clickSelector('footer.entry-footer a[href="/feed.xml"]')

    assert.deepEqual(radarSim.events(), [
      ['event', 'copy_permalink', { item_slug: 'coding-was-the-pickaxe', surface: 'radar' }],
      [
        'event',
        'external_source_click',
        {
          destination_url: 'https://www.instagram.com/p/DgC06aeAHda/',
          source_domain: 'instagram.com',
          surface: 'radar'
        }
      ],
      ['event', 'reply_click', { channel: 'rss', surface: 'radar' }]
    ])

    // 2d. Check standalone Project page (/projects/termco-py.html) on localhost
    const projectSim = runGaScriptInSandbox(
      projectHtml,
      'http://localhost:4173/projects/termco-py.html'
    )
    assert.equal(projectSim.appendedScripts.length, 0, 'localhost preview must not append gtag.js script')
    projectSim.clickSelector('a[href="https://github.com/scaryPonens/termco-py"]')
    assert.deepEqual(projectSim.events(), [
      [
        'event',
        'external_source_click',
        {
          destination_url: 'https://github.com/scaryPonens/termco-py',
          source_domain: 'github.com',
          surface: 'projects'
        }
      ]
    ])

    // 2e. Contrast check: production hostname DOES load gtag.js & call gtag('config', 'G-ZEZGNBEQJF')
    const prodSim = runGaScriptInSandbox(
      blogHtml,
      'https://reubenpeterpaul.com/blog/20261126-orca-bots-on-our-behalf.html'
    )
    assert.equal(prodSim.appendedScripts.length, 1, 'Production hostname must append gtag.js')
    assert.equal(
      prodSim.appendedScripts[0].src,
      `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`
    )
    const prodEvents = prodSim.events()
    assert.equal(prodEvents[0][0], 'js')
    assert.deepEqual(prodEvents[1], ['config', GA_MEASUREMENT_ID])
  } finally {
    await srv.close()
  }
  console.log('   ✓ Zero GA4 requests on 127.0.0.1 / localhost / LAN IP; dataLayer events & prod gate verified')

  console.log('3. Verifying OpenGraph & Twitter meta tags + 1200×630 PNG headers across all listed pages...')
  const expectedPages = [
    {
      label: 'Homepage',
      htmlPath: join(distDir, 'index.html'),
      expectedType: 'website',
      expectedUrl: `${SITE_BASE}/`,
      expectedOgPng: 'home.png'
    },
    ...publishedRadar.map(item => ({
      label: `Radar (${item.slug})`,
      htmlPath: join(distDir, 'radar', `${item.slug}.html`),
      expectedType: 'article',
      expectedUrl: `${SITE_BASE}${item.permalink}`,
      expectedOgPng: `radar-${item.slug}.png`
    })),
    ...listedThoughts.map(entry => ({
      label: `Field Note (${entry.slug})`,
      htmlPath: join(distDir, 'blog', entry.filename),
      expectedType: 'article',
      expectedUrl: `${SITE_BASE}/blog/${entry.filename}`,
      expectedOgPng: `blog-${entry.slug}.png`
    })),
    ...publishedProjects.map(proj => ({
      label: `Project (${proj.slug})`,
      htmlPath: join(distDir, 'projects', proj.filename),
      expectedType: 'article',
      expectedUrl: `${SITE_BASE}/projects/${proj.filename}`,
      expectedOgPng: `project-${proj.slug}.png`
    }))
  ]

  for (const page of expectedPages) {
    const html = await readFile(page.htmlPath, 'utf-8')
    const $ = cheerio.load(html)
    const expectedImageUrl = `${SITE_BASE}/og/${page.expectedOgPng}`

    assert.equal($('meta[property="og:type"]').attr('content'), page.expectedType, `${page.label} og:type`)
    assert.equal($('meta[property="og:site_name"]').attr('content'), 'Reuben Peter-Paul', `${page.label} og:site_name`)
    assert($('meta[property="og:title"]').attr('content')?.trim(), `${page.label} missing og:title`)
    assert($('meta[property="og:description"]').attr('content')?.trim(), `${page.label} missing og:description`)
    assert.equal($('meta[property="og:url"]').attr('content'), page.expectedUrl, `${page.label} og:url`)
    assert.equal($('meta[property="og:image"]').attr('content'), expectedImageUrl, `${page.label} og:image`)
    assert.equal($('meta[property="og:image:width"]').attr('content'), '1200', `${page.label} og:image:width`)
    assert.equal($('meta[property="og:image:height"]').attr('content'), '630', `${page.label} og:image:height`)

    assert.equal($('meta[name="twitter:card"]').attr('content'), 'summary_large_image', `${page.label} twitter:card`)
    assert($('meta[name="twitter:title"]').attr('content')?.trim(), `${page.label} missing twitter:title`)
    assert($('meta[name="twitter:description"]').attr('content')?.trim(), `${page.label} missing twitter:description`)
    assert.equal($('meta[name="twitter:image"]').attr('content'), expectedImageUrl, `${page.label} twitter:image`)

    const pngPath = join(distDir, 'og', page.expectedOgPng)
    const pngBuf = await readFile(pngPath)
    const { width, height } = parsePngDimensions(pngBuf)
    assert.equal(width, 1200, `${page.expectedOgPng} width must be 1200, got ${width}`)
    assert.equal(height, 630, `${page.expectedOgPng} height must be 630, got ${height}`)
  }
  console.log(`   ✓ All ${expectedPages.length} listed pages have complete OG/Twitter tags & valid 1200×630 PNGs`)

  console.log('4. Verifying dist/sitemap.xml and dist/robots.txt contents + unlisted/archived exclusion...')
  const [sitemapXml, robotsTxt] = await Promise.all([
    readFile(join(distDir, 'sitemap.xml'), 'utf-8'),
    readFile(join(distDir, 'robots.txt'), 'utf-8')
  ])

  assert.equal(
    robotsTxt,
    `User-agent: *\nAllow: /\n\nSitemap: ${SITE_BASE}/sitemap.xml\n`,
    'robots.txt content mismatch'
  )

  const $xml = cheerio.load(sitemapXml, { xmlMode: true })
  const sitemapLocs = $xml('urlset > url > loc').toArray().map(el => $xml(el).text().trim())

  const expectedLocs = expectedPages.map(p => p.expectedUrl)
  assert.equal(sitemapLocs.length, expectedLocs.length, 'sitemap.xml URL count mismatch')
  for (const url of expectedLocs) {
    assert(sitemapLocs.includes(url), `sitemap.xml missing expected URL: ${url}`)
  }

  // Verify exclusion rules for draft: true, archived: true, unlisted: true, external_url, while keeping status: 'draft'
  const syntheticEntries = collectSitemapEntries({
    siteBase: 'https://reubenpeterpaul.com',
    thoughts: [
      { slug: 'listed-draft', filename: 'listed-draft.html', date: '2026-11-26', status: 'draft', draft: false, archived: false, unlisted: false },
      { slug: 'hidden-draft', filename: 'hidden-draft.html', date: '2026-11-27', draft: true, archived: false, unlisted: false },
      { slug: 'archived-note', filename: 'archived-note.html', date: '2026-11-28', draft: false, archived: true, unlisted: false },
      { slug: 'unlisted-note', filename: 'unlisted-note.html', date: '2026-11-29', draft: false, archived: false, unlisted: true },
      { slug: 'ext-note', external_url: 'https://example.com/post', date: '2026-11-30', draft: false, archived: false, unlisted: false }
    ],
    radarItems: [
      { slug: 'pub-radar', permalink: '/radar/pub-radar.html', date: '2026-12-01', draft: false },
      { slug: 'draft-radar', permalink: '/radar/draft-radar.html', date: '2026-12-02', draft: true }
    ],
    projects: [
      { slug: 'pub-proj', filename: 'pub-proj.html', date: '2025-08-17', draft: false, archived: false, unlisted: false },
      { slug: 'unlisted-proj', filename: 'unlisted-proj.html', date: '2025-09-01', draft: false, archived: false, unlisted: true },
      { slug: 'archived-proj', filename: 'archived-proj.html', date: '2025-09-02', draft: false, archived: true, unlisted: false }
    ]
  })
  assert.deepEqual(syntheticEntries, [
    { loc: 'https://reubenpeterpaul.com/', lastmod: '2026-12-01' },
    { loc: 'https://reubenpeterpaul.com/radar/pub-radar.html', lastmod: '2026-12-01' },
    { loc: 'https://reubenpeterpaul.com/blog/listed-draft.html', lastmod: '2026-11-26' },
    { loc: 'https://reubenpeterpaul.com/projects/pub-proj.html', lastmod: '2025-08-17' }
  ])

  console.log(`   ✓ dist/sitemap.xml (${sitemapLocs.length} URLs) and dist/robots.txt verified with strict exclusion rules`)
  console.log('\nAll SEO, OpenGraph, and GA4 analytics checks passed!')
}

await main()
