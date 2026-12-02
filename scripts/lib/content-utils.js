import { readFileSync } from 'fs'
import { readdir, readFile, mkdir, copyFile, stat } from 'fs/promises'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import * as cheerio from 'cheerio'
import { marked } from 'marked'
import hljs from 'highlight.js'
import dotenv from 'dotenv'

dotenv.config({ quiet: true })

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

export const projectRoot = join(__dirname, '..', '..')
export const SITE_BASE = (process.env.SITE_BASE || 'https://reubenpeterpaul.com').replace(/\/+$/, '')
export const GA_MEASUREMENT_ID = 'G-ZEZGNBEQJF'

const ENTRY_COMMENTS_CSS = readFileSync(join(__dirname, 'entry-comments.css'), 'utf-8').trim()
const ENTRY_COMMENTS_JS = readFileSync(join(__dirname, 'entry-comments.js'), 'utf-8').trim()

export function resolveCommentsApiUrl(env = process.env) {
  return String(env.COMMENTS_API_URL || '').trim().replace(/\/+$/, '')
}

let markedConfigured = false
export function getMarked() {
  if (!markedConfigured) {
    marked.setOptions({
      highlight(code, lang) {
        if (lang && hljs.getLanguage(lang)) {
          try {
            return hljs.highlight(code, { language: lang }).value
          } catch (err) {
            console.warn(`Error highlighting ${lang}:`, err)
          }
        }
        return hljs.highlightAuto(code).value
      },
      langPrefix: 'hljs language-',
      breaks: true,
      gfm: true
    })
    markedConfigured = true
  }
  return marked
}

export function escapeHtml(text) {
  const map = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  }
  return String(text).replace(/[&<>"']/g, m => map[m])
}

export function escapeXml(text) {
  return escapeHtml(text)
}

export function escapeCdata(text) {
  return String(text).replace(/\]\]>/g, ']]]]><![CDATA[>')
}

export function normalizeDate(d) {
  if (!d) return null
  if (typeof d === 'string') return d.split('T')[0]
  if (d instanceof Date && !isNaN(d.getTime())) return d.toISOString().split('T')[0]
  return null
}

export function toRssPubDate(dateStr) {
  if (!dateStr) return new Date().toUTCString()
  // Use midday UTC for YYYY-MM-DD dates so local timezone conversions don't shift the calendar day
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? `${dateStr}T12:00:00Z` : dateStr
  const parsed = new Date(iso)
  return isNaN(parsed.getTime()) ? new Date().toUTCString() : parsed.toUTCString()
}

export function formatDisplayDate(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || ''
  const [year, month, day] = dateStr.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
  })
}

export function stripHtml(html) {
  return String(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#039;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

export function absoluteUrlsInHtml(html, basePath = '/blog') {
  const sectionBase = SITE_BASE + basePath
  return String(html)
    .replace(/\bsrc="assets\//g, `src="${sectionBase}/assets/`)
    .replace(/\bsrc='assets\//g, `src='${sectionBase}/assets/`)
    .replace(/\bhref="assets\//g, `href="${sectionBase}/assets/`)
    .replace(/\bhref='assets\//g, `href='${sectionBase}/assets/`)
    .replace(/\bsrc="\/blog\/assets\//g, `src="${SITE_BASE}/blog/assets/`)
    .replace(/\bhref="\/blog\/assets\//g, `href="${SITE_BASE}/blog/assets/`)
    .replace(/\bhref="\//g, `href="${SITE_BASE}/`)
    .replace(/\bhref='\//g, `href='${SITE_BASE}/`)
}

export async function copyFavicon() {
  const src = join(projectRoot, 'src', 'static', 'favicon.ico')
  const dests = [
    join(projectRoot, 'public', 'favicon.ico'),
    join(projectRoot, 'dist', 'favicon.ico')
  ]
  for (const dest of dests) {
    try {
      await mkdir(dirname(dest), { recursive: true })
      await copyFile(src, dest)
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.warn('Could not copy favicon.ico:', err)
      }
    }
  }
}

export async function getBlogCSS() {
  const cssPath = join(projectRoot, 'src', 'styles', 'blog.css')
  return await readFile(cssPath, 'utf-8')
}

export async function copyAssets(sourceDir, destDir) {
  try {
    const files = await readdir(sourceDir)
    await mkdir(destDir, { recursive: true })

    for (const file of files) {
      const sourcePath = join(sourceDir, file)
      const destPath = join(destDir, file)
      const fileStat = await stat(sourcePath)

      if (fileStat.isDirectory()) {
        await copyAssets(sourcePath, destPath)
      } else {
        await copyFile(sourcePath, destPath)
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn(`Warning: Could not copy assets: ${error.message}`)
    }
  }
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function googleAnalyticsHeadHtml(indent = '  ') {
  return `${indent}<!-- Google tag (gtag.js) -->
${indent}<script data-orca-ga4>
${indent}  window.dataLayer = window.dataLayer || [];
${indent}  function gtag(){window.dataLayer.push(arguments);}
${indent}  window.gtag = window.gtag || gtag;
${indent}  (function() {
${indent}    var loc = window.location || {};
${indent}    var host = loc.hostname || '';
${indent}    if (host === 'reubenpeterpaul.com' || host === 'www.reubenpeterpaul.com') {
${indent}      var s = document.createElement('script');
${indent}      s.async = true;
${indent}      s.src = 'https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}';
${indent}      (document.head || document.documentElement).appendChild(s);
${indent}      gtag('js', new Date());
${indent}      gtag('config', '${GA_MEASUREMENT_ID}');
${indent}    }
${indent}    if (window.__orcaEngagementBound || typeof document === 'undefined' || !document.addEventListener) return;
${indent}    window.__orcaEngagementBound = true;
${indent}    function resolveSurface() {
${indent}      var p = (window.location && window.location.pathname) || '/';
${indent}      if (p.indexOf('/radar/') === 0) return 'radar';
${indent}      if (p.indexOf('/blog/') === 0) return 'blog';
${indent}      if (p.indexOf('/projects/') === 0) return 'projects';
${indent}      return 'home';
${indent}    }
${indent}    document.addEventListener('click', function(ev) {
${indent}      var target = ev && ev.target;
${indent}      if (target && target.nodeType === 3) target = target.parentElement;
${indent}      if (!target || typeof target.closest !== 'function') return;
${indent}      var surface = resolveSurface();
${indent}      var copyBtn = target.closest('.radar-copy-btn, #copy-permalink, [data-copy-permalink]');
${indent}      if (copyBtn) {
${indent}        var slug = copyBtn.getAttribute('data-item-slug');
${indent}        if (!slug) {
${indent}          var card = copyBtn.closest('article[id^="radar-"]');
${indent}          if (card && card.id) slug = card.id.replace(/^radar-/, '');
${indent}        }
${indent}        if (!slug && window.location && window.location.pathname) {
${indent}          var m = window.location.pathname.match(/^\\/(?:radar|blog|projects)\\/([^/?#]+?)(?:\\.html)?$/);
${indent}          if (m) slug = m[1];
${indent}        }
${indent}        if (slug && typeof window.gtag === 'function') {
${indent}          window.gtag('event', 'copy_permalink', { item_slug: slug, surface: surface });
${indent}        }
${indent}        return;
${indent}      }
${indent}      var link = target.closest('a[href]');
${indent}      if (!link) return;
${indent}      var rawHref = (link.getAttribute('href') || '').trim();
${indent}      if (!rawHref) return;
${indent}      if (link.closest('footer')) {
${indent}        var channel = null;
${indent}        if (/^mailto:/i.test(rawHref)) channel = 'email';
${indent}        else if (/linkedin\\.com/i.test(rawHref)) channel = 'linkedin';
${indent}        else if (/(?:^|\\/)feed\\.xml(?:[?#]|$)/i.test(rawHref)) channel = 'rss';
${indent}        else if (/github\\.com/i.test(rawHref)) channel = 'github';
${indent}        if (channel && typeof window.gtag === 'function') {
${indent}          window.gtag('event', 'reply_click', { channel: channel, surface: surface });
${indent}        }
${indent}        return;
${indent}      }
${indent}      if (link.closest('.hero-nav, .standalone-topbar, .topbar')) return;
${indent}      if (/(?:^|\\/)feed\\.xml(?:[?#]|$)/i.test(rawHref)) {
${indent}        if (typeof window.gtag === 'function') {
${indent}          window.gtag('event', 'reply_click', { channel: 'rss', surface: surface });
${indent}        }
${indent}        return;
${indent}      }
${indent}      if (!/^https?:\\/\\//i.test(rawHref)) return;
${indent}      try {
${indent}        var parsed = new URL(rawHref, (window.location && window.location.origin) || 'https://reubenpeterpaul.com');
${indent}        var destHost = (parsed.hostname || '').toLowerCase().replace(/^www\\./, '');
${indent}        var curHost = ((window.location && window.location.hostname) || '').toLowerCase().replace(/^www\\./, '');
${indent}        if (!destHost || destHost === 'reubenpeterpaul.com' || (curHost && destHost === curHost)) return;
${indent}        if (typeof window.gtag === 'function') {
${indent}          window.gtag('event', 'external_source_click', {
${indent}            destination_url: parsed.href,
${indent}            source_domain: destHost,
${indent}            surface: surface
${indent}          });
${indent}        }
${indent}      } catch (e) {}
${indent}    }, true);
${indent}  })();
${indent}</script>`
}

const EXISTING_ORCA_GA_BLOCK_RE =
  /([ \t]*)(?:<!--\s*Google tag \(gtag\.js\)\s*-->\s*\r?\n[ \t]*)?<script\s+data-orca-ga4>[\s\S]*?<\/script>/i

const UNCONDITIONAL_GA_BLOCK_RE =
  /([ \t]*)(?:<!--\s*Google tag \(gtag\.js\)\s*-->\s*\r?\n[ \t]*)?<script[^>]*src=["']https:\/\/www\.googletagmanager\.com\/gtag\/js\?id=G-ZEZGNBEQJF["'][^>]*><\/script>\s*<script>[\s\S]*?gtag\(\s*['"]config['"]\s*,\s*['"]G-ZEZGNBEQJF['"]\s*\)\s*;?\s*<\/script>/i

export function injectGoogleAnalytics(rawHtml) {
  if (EXISTING_ORCA_GA_BLOCK_RE.test(rawHtml)) {
    return rawHtml.replace(EXISTING_ORCA_GA_BLOCK_RE, (_, indent = '  ') => googleAnalyticsHeadHtml(indent))
  }
  if (rawHtml.includes('data-orca-ga4')) {
    return rawHtml
  }
  if (UNCONDITIONAL_GA_BLOCK_RE.test(rawHtml)) {
    return rawHtml.replace(UNCONDITIONAL_GA_BLOCK_RE, (_, indent = '  ') => googleAnalyticsHeadHtml(indent))
  }
  const headOpenMatch = rawHtml.match(/<head(?:\s[^>]*)?>/i)
  if (headOpenMatch && headOpenMatch.index !== undefined) {
    const insertIdx = headOpenMatch.index + headOpenMatch[0].length
    return rawHtml.slice(0, insertIdx) + `\n${googleAnalyticsHeadHtml('  ')}` + rawHtml.slice(insertIdx)
  }
  const block = `\n${googleAnalyticsHeadHtml('  ')}\n`
  const headCloseMatch = rawHtml.match(/<\/head>/i)
  if (headCloseMatch && headCloseMatch.index !== undefined) {
    return rawHtml.slice(0, headCloseMatch.index) + block + rawHtml.slice(headCloseMatch.index)
  }
  return block + rawHtml
}

export function socialMetaHeadHtml({
  type = 'article',
  siteName = 'Reuben Peter-Paul',
  title,
  description,
  url,
  imageUrl,
  includeCanonical = true,
  indent = '  '
}) {
  const safeTitle = escapeHtml(title || siteName)
  const safeDesc = escapeHtml(description || title || siteName)
  const safeSite = escapeHtml(siteName)
  const safeUrl = escapeHtml(url)
  const safeImg = escapeHtml(imageUrl)
  const tags = [
    `${indent}<meta name="description" content="${safeDesc}">`
  ]
  if (includeCanonical && url) {
    tags.push(`${indent}<link rel="canonical" href="${safeUrl}">`)
  }
  tags.push(
    `${indent}<meta property="og:type" content="${escapeHtml(type)}">`,
    `${indent}<meta property="og:site_name" content="${safeSite}">`,
    `${indent}<meta property="og:title" content="${safeTitle}">`,
    `${indent}<meta property="og:description" content="${safeDesc}">`,
    `${indent}<meta property="og:url" content="${safeUrl}">`,
    `${indent}<meta property="og:image" content="${safeImg}">`,
    `${indent}<meta property="og:image:width" content="1200">`,
    `${indent}<meta property="og:image:height" content="630">`,
    `${indent}<meta name="twitter:card" content="summary_large_image">`,
    `${indent}<meta name="twitter:title" content="${safeTitle}">`,
    `${indent}<meta name="twitter:description" content="${safeDesc}">`,
    `${indent}<meta name="twitter:image" content="${safeImg}">`
  )
  return tags.join('\n')
}

export function injectSocialMeta(
  rawHtml,
  {
    type = 'article',
    siteName = 'Reuben Peter-Paul',
    title,
    description,
    url,
    imageUrl
  } = {}
) {
  const headOpenMatch = rawHtml.match(/<head(?:\s[^>]*)?>/i)
  const headCloseMatch = rawHtml.match(/<\/head>/i)
  if (
    !headOpenMatch ||
    headOpenMatch.index === undefined ||
    !headCloseMatch ||
    headCloseMatch.index === undefined ||
    headCloseMatch.index < headOpenMatch.index
  ) {
    return rawHtml
  }

  const bodyStart = headOpenMatch.index + headOpenMatch[0].length
  let headInner = rawHtml.slice(bodyStart, headCloseMatch.index)
  const additions = []

  function upsertMeta(attrKind, attrValue, contentValue, overwriteExisting = false) {
    if (!contentValue) return
    const escapedAttr = escapeRegex(attrValue)
    const safeVal = escapeHtml(contentValue)
    const forwardRe = new RegExp(
      `(<meta\\b[^>]*\\b${attrKind}=["']${escapedAttr}["'][^>]*\\bcontent=)(["'])[^"']*\\2([^>]*>)`,
      'i'
    )
    const reverseRe = new RegExp(
      `(<meta\\b[^>]*\\bcontent=)(["'])[^"']*\\2([^>]*\\b${attrKind}=["']${escapedAttr}["'][^>]*>)`,
      'i'
    )
    if (forwardRe.test(headInner)) {
      if (overwriteExisting) {
        headInner = headInner.replace(forwardRe, `$1"${safeVal}"$3`)
      }
      return
    }
    if (reverseRe.test(headInner)) {
      if (overwriteExisting) {
        headInner = headInner.replace(reverseRe, `$1"${safeVal}"$3`)
      }
      return
    }
    additions.push(`  <meta ${attrKind}="${attrValue}" content="${safeVal}">`)
  }

  const effectiveTitle = title || siteName
  const effectiveDesc = description || effectiveTitle

  upsertMeta('name', 'description', effectiveDesc, false)
  if (url && !/<link\b[^>]*\brel=["']canonical["']/i.test(headInner)) {
    additions.push(`  <link rel="canonical" href="${escapeHtml(url)}">`)
  }
  upsertMeta('property', 'og:type', type, false)
  upsertMeta('property', 'og:site_name', siteName, false)
  upsertMeta('property', 'og:title', effectiveTitle, false)
  upsertMeta('property', 'og:description', effectiveDesc, false)
  upsertMeta('property', 'og:url', url, false)
  if (imageUrl) {
    upsertMeta('property', 'og:image', imageUrl, true)
    upsertMeta('property', 'og:image:width', '1200', true)
    upsertMeta('property', 'og:image:height', '630', true)
  }
  upsertMeta('name', 'twitter:card', 'summary_large_image', true)
  upsertMeta('name', 'twitter:title', effectiveTitle, false)
  upsertMeta('name', 'twitter:description', effectiveDesc, false)
  if (imageUrl) {
    upsertMeta('name', 'twitter:image', imageUrl, true)
  }

  if (additions.length > 0) {
    const styleIdx = headInner.search(/\n[ \t]*<style\b/i)
    if (styleIdx !== -1) {
      headInner = `${headInner.slice(0, styleIdx)}\n${additions.join('\n')}${headInner.slice(styleIdx)}`
    } else {
      const trailing = headInner.endsWith('\n') ? '' : '\n'
      headInner = `${headInner}${trailing}${additions.join('\n')}\n`
    }
  }

  return rawHtml.slice(0, bodyStart) + headInner + rawHtml.slice(headCloseMatch.index)
}

export function googleFontsHeadHtml() {
  return `  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Inter:wght@400;500;600;700&family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;1,6..72,400&display=swap" rel="stylesheet">`
}

export function themeInitScriptHtml() {
  return `  <script>
    (function() {
      var stored = localStorage.getItem('darkMode');
      var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      if (stored === 'true' || (stored === null && prefersDark)) {
        document.documentElement.classList.add('dark');
      }
    })();
  </script>`
}

export function standaloneTopbarHtml(backHref = '/') {
  return `    <nav class="standalone-topbar" aria-label="Site navigation">
      <a href="${escapeHtml(backHref)}" class="standalone-back">← Reuben Peter-Paul</a>
      <button type="button" id="theme-toggle" class="theme-toggle" aria-label="Toggle color theme">
        <span aria-hidden="true">◐</span>
        <span>Theme</span>
      </button>
    </nav>`
}

export function themeToggleScriptHtml() {
  return `  <script>
    (function() {
      var btn = document.getElementById('theme-toggle');
      if (!btn) return;
      function syncLabel() {
        var isDark = document.documentElement.classList.contains('dark');
        btn.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');
        btn.setAttribute('title', isDark ? 'Switch to light mode' : 'Switch to dark mode');
      }
      syncLabel();
      btn.addEventListener('click', function() {
        var isDark = document.documentElement.classList.toggle('dark');
        localStorage.setItem('darkMode', isDark ? 'true' : 'false');
        syncLabel();
      });
    })();
  </script>`
}

export function copyPermalinkScriptHtml() {
  return `  <script data-copy-permalink-init>
    (function() {
      if (window.__orcaCopyPermalinkBound || typeof document === 'undefined' || !document.addEventListener) return;
      window.__orcaCopyPermalinkBound = true;
      document.addEventListener('click', function(ev) {
        var target = ev && ev.target;
        if (target && target.nodeType === 3) target = target.parentElement;
        if (!target || typeof target.closest !== 'function') return;
        var btn = target.closest('[data-copy-permalink]');
        if (!btn) return;
        var url = (window.location && window.location.origin ? window.location.origin : 'https://reubenpeterpaul.com') +
          ((window.location && window.location.pathname) || '/');
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).catch(function() {});
        } else if (document.createElement && document.body) {
          try {
            var input = document.createElement('textarea');
            input.value = url;
            input.setAttribute('readonly', '');
            input.style.position = 'absolute';
            input.style.left = '-9999px';
            document.body.appendChild(input);
            input.select();
            document.execCommand('copy');
            document.body.removeChild(input);
          } catch (e) {}
        }
        var origLabel = btn.getAttribute('data-orig-label') || btn.textContent || 'Copy link';
        btn.setAttribute('data-orig-label', origLabel);
        btn.textContent = 'Copied';
        if (btn.classList) btn.classList.add('is-copied');
        if (btn.__copyTimer) clearTimeout(btn.__copyTimer);
        btn.__copyTimer = setTimeout(function() {
          btn.textContent = origLabel;
          if (btn.classList) btn.classList.remove('is-copied');
        }, 1800);
      });
    })();
  </script>`
}

export function entryFooterHtml({ slug = null, includeCopyLink = true } = {}) {
  const slugAttr = slug ? ` data-item-slug="${escapeHtml(slug)}"` : ''
  const copyMarkup = includeCopyLink
    ? `        <button type="button" class="entry-copy-btn" data-copy-permalink${slugAttr}>Copy link</button>\n        <span class="entry-footer-sep" aria-hidden="true">·</span>\n`
    : ''
  return `    <footer class="entry-footer">
      <p>
        Have a note or counterpoint? Reply on <a href="https://www.linkedin.com/in/reubenpeterpaul/" target="_blank" rel="noopener noreferrer">LinkedIn</a>
        or by <a href="mailto:reuben.peterpaul@protonmail.com">email</a>.
      </p>
      <div class="entry-footer-links">
${copyMarkup}        <a href="/feed.xml">RSS</a>
        <span class="entry-footer-sep" aria-hidden="true">·</span>
        <a href="https://github.com/scaryponens" target="_blank" rel="noopener noreferrer">GitHub</a>
        <span class="entry-footer-sep" aria-hidden="true">·</span>
        <a href="https://www.linkedin.com/in/reubenpeterpaul/" target="_blank" rel="noopener noreferrer">LinkedIn</a>
        <span class="entry-footer-sep" aria-hidden="true">·</span>
        <a href="mailto:reuben.peterpaul@protonmail.com">Email</a>
      </div>
    </footer>`
}

const STANDALONE_FOOTER_ENHANCED_CSS = `  <style data-entry-footer-enhanced>
    .foot-actions,
    .entry-footer-links {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 0.35rem 0.55rem;
      font-family: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12.5px;
      color: var(--ex-faint, var(--color-text-faint, #7c6f64));
    }
    .foot-actions {
      flex-basis: 100%;
      margin-top: 2px;
    }
    .foot-actions a {
      color: var(--ex-text, var(--color-text, #1c1a17));
      text-decoration: underline;
      text-decoration-thickness: 1px;
      text-underline-offset: 3px;
      text-decoration-color: var(--ex-border, var(--color-border, #dfd9ce));
      transition: color 0.15s ease, text-decoration-color 0.15s ease;
    }
    .foot-actions a:hover {
      color: var(--ex-accent, var(--color-accent, #af3a03));
      text-decoration-color: var(--ex-accent, var(--color-accent, #af3a03));
    }
    .entry-copy-btn {
      font-family: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12.5px;
      line-height: inherit;
      background: transparent;
      border: none;
      padding: 0;
      cursor: pointer;
      color: var(--ex-text, var(--color-text, #1c1a17));
      text-decoration: underline;
      text-decoration-thickness: 1px;
      text-underline-offset: 3px;
      text-decoration-color: var(--ex-border, var(--color-border, #dfd9ce));
      transition: color 0.15s ease, text-decoration-color 0.15s ease;
    }
    .entry-copy-btn:hover,
    .entry-copy-btn.is-copied {
      color: var(--ex-accent, var(--color-accent, #af3a03));
      text-decoration-color: var(--ex-accent, var(--color-accent, #af3a03));
    }
    .entry-footer-sep {
      opacity: 0.6;
    }
  </style>`

export function injectStandaloneFooterActions(rawHtml, { slug = null } = {}) {
  if (rawHtml.includes('data-entry-footer-enhanced')) {
    return rawHtml
  }

  const $ = cheerio.load(rawHtml)
  const hasCopyBtn = $('.radar-copy-btn, #copy-permalink, [data-copy-permalink]').length > 0
  const hasFooter = $('footer').length > 0
  const hasFooterRss = $('footer a[href="/feed.xml"], footer a[href$="/feed.xml"]').length > 0
  const hasFooterLinkedin = $('footer a[href*="linkedin.com"]').length > 0
  const hasFooterEmail = $('footer a[href^="mailto:"]').length > 0

  if (hasCopyBtn && hasFooter && hasFooterRss && hasFooterLinkedin && hasFooterEmail) {
    return rawHtml
  }

  let out = rawHtml

  const headCloseMatch = out.match(/<\/head>/i)
  if (headCloseMatch && headCloseMatch.index !== undefined) {
    out = out.slice(0, headCloseMatch.index) + `${STANDALONE_FOOTER_ENHANCED_CSS}\n` + out.slice(headCloseMatch.index)
  }

  const slugAttr = slug ? ` data-item-slug="${escapeHtml(slug)}"` : ''

  if (hasFooter) {
    const footerCloseIdx = out.toLowerCase().lastIndexOf('</footer>')
    if (footerCloseIdx !== -1) {
      const replyPrompt = !hasFooterLinkedin || !hasFooterEmail
        ? `\n      <p data-entry-footer-reply>Have a note or counterpoint? Reply on <a href="https://www.linkedin.com/in/reubenpeterpaul/" target="_blank" rel="noopener noreferrer">LinkedIn</a> or by <a href="mailto:reuben.peterpaul@protonmail.com">email</a>.</p>`
        : ''
      const actionItems = []
      if (!hasCopyBtn) {
        actionItems.push(`<button type="button" class="entry-copy-btn" data-copy-permalink${slugAttr}>Copy link</button>`)
      }
      if (!hasFooterRss) {
        actionItems.push('<a href="/feed.xml">RSS</a>')
        actionItems.push('<a href="https://github.com/scaryponens" target="_blank" rel="noopener noreferrer">GitHub</a>')
        actionItems.push('<a href="https://www.linkedin.com/in/reubenpeterpaul/" target="_blank" rel="noopener noreferrer">LinkedIn</a>')
        actionItems.push('<a href="mailto:reuben.peterpaul@protonmail.com">Email</a>')
      }
      const actionsHtml = actionItems.length > 0
        ? `\n      <div class="foot-actions" data-entry-footer-enhanced>\n        ${actionItems.join('\n        <span class="entry-footer-sep" aria-hidden="true">·</span>\n        ')}\n      </div>\n    `
        : ''
      out = out.slice(0, footerCloseIdx) + replyPrompt + actionsHtml + out.slice(footerCloseIdx)
    }
  } else {
    const footerBlock = `\n${entryFooterHtml({ slug, includeCopyLink: !hasCopyBtn }).replace('<footer class="entry-footer">', '<footer class="entry-footer" data-entry-footer-enhanced>')}\n`
    const mainCloseIdx = out.toLowerCase().lastIndexOf('</main>')
    const bodyCloseIdx = out.toLowerCase().lastIndexOf('</body>')
    const insertAt = mainCloseIdx !== -1 ? mainCloseIdx : bodyCloseIdx
    if (insertAt !== -1) {
      out = out.slice(0, insertAt) + footerBlock + out.slice(insertAt)
    } else {
      out = out + footerBlock
    }
  }

  if (!hasCopyBtn && !out.includes('data-copy-permalink-init')) {
    const bodyCloseIdx = out.toLowerCase().lastIndexOf('</body>')
    const scriptBlock = `${copyPermalinkScriptHtml()}\n`
    if (bodyCloseIdx !== -1) {
      out = out.slice(0, bodyCloseIdx) + scriptBlock + out.slice(bodyCloseIdx)
    } else {
      out = out + `\n${scriptBlock}`
    }
  }

  return out
}

export function commentsSectionHtml({ slug, apiUrl = '' }) {
  const safeSlug = escapeHtml(slug)
  const safeApi = escapeHtml(String(apiUrl || '').trim().replace(/\/+$/, ''))
  return `    <section class="entry-comments" data-comments-section data-nosnippet data-comments-slug="${safeSlug}" data-comments-api="${safeApi}" aria-labelledby="entry-comments-heading" hidden>
      <div class="entry-comments-head">
        <div class="entry-comments-title-group">
          <h2 id="entry-comments-heading" class="entry-comments-kicker">NOTES &amp; COUNTERPOINTS</h2>
          <span class="entry-comments-count" data-comments-count>0</span>
        </div>
        <span class="entry-comments-preview-pill" data-comments-local-badge hidden>LOCAL PREVIEW</span>
      </div>
      <div class="entry-comments-list" data-comments-list></div>
      <p class="entry-comments-paused" data-comments-paused hidden>Comments are temporarily paused.</p>
      <form class="entry-comments-form" data-comments-form novalidate>
        <div class="entry-comments-field">
          <label class="entry-comments-label" for="entry-comment-name">Name</label>
          <input id="entry-comment-name" class="entry-comments-input" type="text" name="authorName" maxlength="60" required autocomplete="name">
        </div>
        <div class="entry-comments-field">
          <label class="entry-comments-label" for="entry-comment-body">Note</label>
          <textarea id="entry-comment-body" class="entry-comments-textarea" name="body" rows="3" maxlength="2000" required></textarea>
        </div>
        <div class="entry-comments-hp" aria-hidden="true">
          <label for="entry-comment-website">Website</label>
          <input id="entry-comment-website" type="text" name="website" tabindex="-1" autocomplete="off">
        </div>
        <div class="entry-comments-actions">
          <button type="submit" class="entry-comments-submit" data-comments-submit>Post note</button>
          <p class="entry-comments-feedback" data-comments-feedback role="status" aria-live="polite" hidden></p>
        </div>
      </form>
    </section>`
}

export function injectCommentsSection(rawHtml, { slug, apiUrl = resolveCommentsApiUrl() } = {}) {
  if (!slug || rawHtml.includes('data-comments-section')) {
    return rawHtml
  }

  let out = rawHtml
  const headStyleBlock = `\n  <style data-entry-comments>\n${ENTRY_COMMENTS_CSS}\n  </style>\n`
  const headCloseMatch = out.match(/<\/head>/i)
  if (headCloseMatch && headCloseMatch.index !== undefined) {
    out = out.slice(0, headCloseMatch.index) + headStyleBlock + out.slice(headCloseMatch.index)
  } else {
    out = headStyleBlock + out
  }

  const sectionBlock = `\n${commentsSectionHtml({ slug, apiUrl })}\n`
  const footerMatches = [...out.matchAll(/<footer\b/gi)]
  if (footerMatches.length > 0) {
    const lastFooterIdx = footerMatches[footerMatches.length - 1].index
    out = out.slice(0, lastFooterIdx) + sectionBlock + out.slice(lastFooterIdx)
  } else {
    const mainCloseIdx = out.toLowerCase().lastIndexOf('</main>')
    const bodyCloseIdx = out.toLowerCase().lastIndexOf('</body>')
    const insertAt = mainCloseIdx !== -1 ? mainCloseIdx : bodyCloseIdx
    if (insertAt !== -1) {
      out = out.slice(0, insertAt) + sectionBlock + out.slice(insertAt)
    } else {
      out = out + sectionBlock
    }
  }

  const scriptBlock = `\n  <script data-entry-comments>\n${ENTRY_COMMENTS_JS}\n  </script>\n`
  const bodyCloseIdx = out.toLowerCase().lastIndexOf('</body>')
  if (bodyCloseIdx !== -1) {
    out = out.slice(0, bodyCloseIdx) + scriptBlock + out.slice(bodyCloseIdx)
  } else {
    out = out + scriptBlock
  }

  return out
}
