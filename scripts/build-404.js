import { mkdir, writeFile } from 'fs/promises'
import { join } from 'path'
import { pathToFileURL } from 'url'
import {
  projectRoot,
  SITE_BASE,
  getBlogCSS,
  googleAnalyticsHeadHtml,
  socialMetaHeadHtml,
  googleFontsHeadHtml,
  themeInitScriptHtml,
  standaloneTopbarHtml,
  themeToggleScriptHtml,
  entryFooterHtml
} from './lib/content-utils.js'

export function generate404HTML(css, { siteBase = SITE_BASE } = {}) {
  const base = siteBase.replace(/\/+$/, '')

  return `<!DOCTYPE html>
<html lang="en">
<head>
${googleAnalyticsHeadHtml('  ')}
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex">
  <title>Page not found — Reuben Peter-Paul</title>
${socialMetaHeadHtml({
  type: 'website',
  title: 'Page not found — Reuben Peter-Paul',
  description: 'Working radar and field notes from Reuben Peter-Paul.',
  url: `${base}/`,
  imageUrl: `${base}/og/home.png`,
  includeCanonical: false,
  indent: '  '
})}
  <link rel="icon" type="image/x-icon" href="/favicon.ico">
  <link rel="alternate" type="application/rss+xml" href="/feed.xml" title="RSS">
${googleFontsHeadHtml()}
  <style>
${css}
  </style>
${themeInitScriptHtml()}
</head>
<body>
  <main class="markdown-body not-found-page">
${standaloneTopbarHtml('/')}
    <article class="not-found-entry">
      <p id="not-found-kicker" class="radar-page-kicker">404 · NOT FOUND</p>
      <h1 id="not-found-heading">Page not found.</h1>
      <div class="not-found-path-box">
        <span class="not-found-path-label">Path</span>
        <code id="not-found-path" class="not-found-path-value">/404.html</code>
      </div>
      <div class="not-found-actions">
        <a href="/" class="not-found-action-primary">← Current Worth Looking At &amp; Field Notes</a>
        <a href="/feed.xml" class="not-found-action-secondary">Subscribe via RSS</a>
      </div>
    </article>
${entryFooterHtml({ includeCopyLink: false })}
  </main>
  <script data-not-found-init>
    (function() {
      var loc = window.location || {};
      var pathname = loc.pathname || '/';
      var isArchivedBlog = pathname.indexOf('/blog/') === 0;
      var kickerEl = document.getElementById('not-found-kicker');
      var headingEl = document.getElementById('not-found-heading');
      var pathEl = document.getElementById('not-found-path');
      if (pathEl) pathEl.textContent = pathname;
      if (isArchivedBlog) {
        if (kickerEl) kickerEl.textContent = 'EARLIER NOTE · ARCHIVED';
        if (headingEl) headingEl.textContent = 'This earlier note is archived.';
        if (typeof document !== 'undefined') {
          document.title = 'This earlier note is archived — Reuben Peter-Paul';
        }
      }
      if (typeof window.gtag === 'function') {
        window.gtag('event', 'page_not_found', { page_path: pathname });
      }
    })();
  </script>
${themeToggleScriptHtml()}
</body>
</html>
`
}

export async function build404({
  distDir = join(projectRoot, 'dist'),
  publicDir = join(projectRoot, 'public')
} = {}) {
  try {
    const css = await getBlogCSS()
    const html = generate404HTML(css)

    await mkdir(distDir, { recursive: true })
    await mkdir(publicDir, { recursive: true })

    await Promise.all([
      writeFile(join(distDir, '404.html'), html, 'utf-8'),
      writeFile(join(publicDir, '404.html'), html, 'utf-8')
    ])

    console.log('✓ Generated 404.html (archived /blog/* recovery + page_not_found telemetry)')
    return { html }
  } catch (error) {
    console.error('Error building 404.html:', error)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await build404()
}
