import { readdir, readFile, mkdir, writeFile, rm } from 'fs/promises'
import { join, resolve, basename, extname, sep } from 'path'
import { pathToFileURL } from 'url'
import matter from 'gray-matter'
import {
  projectRoot,
  SITE_BASE,
  getMarked,
  escapeHtml,
  normalizeDate,
  stripHtml,
  copyFavicon,
  copyAssets,
  getBlogCSS,
  googleAnalyticsHeadHtml,
  injectGoogleAnalytics,
  socialMetaHeadHtml,
  injectSocialMeta,
  googleFontsHeadHtml,
  themeInitScriptHtml,
  standaloneTopbarHtml,
  themeToggleScriptHtml,
  copyPermalinkScriptHtml,
  entryFooterHtml,
  injectStandaloneFooterActions,
  resolveCommentsApiUrl,
  injectCommentsSection
} from './lib/content-utils.js'
import { loadToolHoverAssets, injectToolHoverCards } from './build-thoughts.js'

const defaultRadarDir = join(projectRoot, 'radar')
const defaultOutputDir = join(projectRoot, 'dist', 'radar')
const defaultPublicRadarDir = join(projectRoot, 'public', 'radar')

const marked = getMarked()

function inferSource(url) {
  if (!url) return null
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return null
  }
}

function normalizeTags(tags) {
  if (!tags) return []
  if (Array.isArray(tags)) {
    return tags.map(t => String(t).trim()).filter(Boolean)
  }
  if (typeof tags === 'string') {
    return tags.split(',').map(t => t.trim()).filter(Boolean)
  }
  return []
}

function normalizeBots(bots) {
  if (!Array.isArray(bots)) return []
  return bots
    .filter(b => b && typeof b === 'object' && b.name && b.avatar)
    .map(b => ({
      name: String(b.name).trim(),
      role: b.role ? String(b.role).trim() : '',
      avatar: String(b.avatar).trim()
    }))
    .filter(b => b.name && b.avatar)
}

function normalizeRelatedNotes(notes) {
  if (!Array.isArray(notes)) return []
  return notes
    .filter(n => n && typeof n === 'object' && n.title && n.url)
    .map(n => {
      const date = normalizeDate(n.date)
      const status = n.status ? String(n.status).trim().toLowerCase() : null
      return {
        title: String(n.title).trim(),
        url: String(n.url).trim(),
        ...(date ? { date } : {}),
        ...(status ? { status } : {})
      }
    })
    .filter(n => n.title && n.url)
}

function deriveDateAndSlug(file, data) {
  const base = basename(file, '.md')
  let date = normalizeDate(data.date)
  let slug = data.slug ? String(data.slug).trim() : null

  const dashMatch = base.match(/^(\d{4}-\d{2}-\d{2})-(.+)$/)
  const compactMatch = base.match(/^(\d{8})-(.+)$/)

  if (dashMatch) {
    if (!date) date = dashMatch[1]
    if (!slug) slug = dashMatch[2]
  } else if (compactMatch) {
    const raw = compactMatch[1]
    if (!date) date = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
    if (!slug) slug = compactMatch[2]
  } else {
    if (!slug) slug = base
  }

  if (!date) date = new Date().toISOString().split('T')[0]
  return { date, slug }
}

export function generateRadarPageHTML(item, css) {
  const canonicalUrl = `${SITE_BASE}${item.permalink}`
  const description = item.excerpt || item.title

  const isInternal = Boolean(item.url && item.url.startsWith('/'))
  const linkAttrs = isInternal ? '' : ' target="_blank" rel="noopener noreferrer"'
  const linkArrow = isInternal ? '→' : '↗'

  const titleMarkup = item.url
    ? `<a href="${escapeHtml(item.url)}"${linkAttrs} class="radar-page-title-link">${escapeHtml(item.title)}<span class="ext-arrow" aria-hidden="true">${linkArrow}</span></a>`
    : escapeHtml(item.title)

  const metaParts = [
    `<time datetime="${escapeHtml(item.date)}">${escapeHtml(item.date)}</time>`
  ]
  if (item.source) {
    metaParts.push(`<span>${escapeHtml(item.source)}</span>`)
  }
  if (item.tags.length > 0) {
    metaParts.push(`<span>${escapeHtml(item.tags.join(', '))}</span>`)
  }
  const metaMarkup = metaParts.join('<span class="radar-page-sep" aria-hidden="true">·</span>')

  const visitLabel = isInternal
    ? `Read ${escapeHtml(item.source || 'note')}`
    : `Open on ${escapeHtml(item.source || item.url)}`
  const visitLinkMarkup = item.url
    ? `<p class="radar-page-visit"><a href="${escapeHtml(item.url)}"${linkAttrs}>${visitLabel}<span class="ext-arrow" aria-hidden="true">${linkArrow}</span></a></p>`
    : ''

  const botsMarkup = Array.isArray(item.bots) && item.bots.length > 0
    ? `      <div class="radar-chips">
${item.bots.map(bot => `        <div class="radar-chip">
          <img src="${escapeHtml(bot.avatar)}" alt="${escapeHtml(bot.name)} bot avatar" width="34" height="34" />
          <div>
            <span class="radar-chip-name">${escapeHtml(bot.name)}</span>
${bot.role ? `            <span class="radar-chip-role">${escapeHtml(bot.role)}</span>\n` : ''}          </div>
        </div>`).join('\n')}
      </div>\n`
    : ''

  const relatedNotes = Array.isArray(item.related_notes) ? item.related_notes : []
  const relatedHeading = relatedNotes.length === 1 ? 'Related Field Note' : 'Related Field Notes'
  const relatedMarkup = relatedNotes.length > 0
    ? `      <section class="radar-related" aria-label="${relatedHeading}">
        <p class="radar-related-kicker">${relatedHeading}</p>
        <div class="radar-related-list">
${relatedNotes.map(note => {
  const noteInternal = note.url.startsWith('/')
  const noteAttrs = noteInternal ? '' : ' target="_blank" rel="noopener noreferrer"'
  const noteArrow = noteInternal ? '→' : '↗'
  const draftPill = note.status === 'draft' ? '<span class="draft-badge">DRAFT</span>' : ''
  return `          <a href="${escapeHtml(note.url)}"${noteAttrs} class="radar-related-card">
            <span class="radar-related-title">${escapeHtml(note.title)}<span class="ext-arrow" aria-hidden="true">${noteArrow}</span>${draftPill}</span>
${note.date ? `            <time class="radar-related-date" datetime="${escapeHtml(note.date)}">${escapeHtml(note.date)}</time>\n` : ''}          </a>`
}).join('\n')}
        </div>
      </section>\n`
    : ''

  const ogImageUrl = `${SITE_BASE}/og/radar-${item.slug}.png`

  return `<!DOCTYPE html>
<html lang="en">
<head>
${googleAnalyticsHeadHtml('  ')}
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(item.title)} — Reuben Peter-Paul</title>
${socialMetaHeadHtml({
  type: 'article',
  title: item.title,
  description,
  url: canonicalUrl,
  imageUrl: ogImageUrl,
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
  <main class="markdown-body radar-page">
${standaloneTopbarHtml('/#' + item.anchor)}
    <article class="radar-page-entry">
      <p class="radar-page-kicker">WORTH LOOKING AT · RADAR</p>
      <h1>${titleMarkup}</h1>
      <div class="radar-page-meta">
        ${metaMarkup}
      </div>
      <div class="radar-page-body">
${item.bodyHtml}
      </div>
${botsMarkup}      ${visitLinkMarkup}
${relatedMarkup}    </article>
${entryFooterHtml({ slug: item.slug })}
  </main>
${copyPermalinkScriptHtml()}
${themeToggleScriptHtml()}
</body>
</html>`
}

export async function parseRadar({ radarDir = defaultRadarDir } = {}) {
  let dirents = []
  try {
    dirents = await readdir(radarDir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }

  const markdownFiles = dirents
    .filter(entry => entry.isFile() && extname(entry.name) === '.md')
    .map(entry => entry.name)
    .sort()
  const items = []
  const seenSlugs = new Set()
  const resolvedRadarDir = resolve(radarDir)

  for (const file of markdownFiles) {
    const filePath = join(radarDir, file)
    const rawMarkdown = await readFile(filePath, 'utf-8')
    const { data, content } = matter(rawMarkdown)

    if (data.draft) {
      items.push({ file, draft: true })
      continue
    }

    let customHtmlPath = null
    if (data.custom_html) {
      const customHtmlRel = String(data.custom_html).trim()
      const candidatePath = resolve(resolvedRadarDir, customHtmlRel)
      if (!candidatePath.startsWith(resolvedRadarDir + sep)) {
        throw new Error(`custom_html must stay within radar/: ${customHtmlRel}`)
      }
      customHtmlPath = candidatePath
    }

    const { date, slug: baseSlug } = deriveDateAndSlug(file, data)
    let slug = baseSlug
    if (seenSlugs.has(slug)) {
      slug = basename(file, '.md')
    }
    seenSlugs.add(slug)

    const title = data.title ? String(data.title).trim() : slug
    const url = data.url ? String(data.url).trim() : null
    const rawSource = data.source ? String(data.source).trim() : null
    if (rawSource && rawSource.toLowerCase() === 'field note') {
      throw new Error(`Radar source in ${file} must be an external domain/source label, never "field note"`)
    }
    const source = rawSource || inferSource(url)
    const tags = normalizeTags(data.tags)
    const bots = normalizeBots(data.bots)
    const related_notes = normalizeRelatedNotes(data.related_notes)
    const bodyHtml = content.trim() ? marked.parse(content.trim()) : ''
    const excerpt = stripHtml(bodyHtml)

    items.push({
      file,
      draft: false,
      title,
      slug,
      anchor: `radar-${slug}`,
      date,
      url,
      source,
      tags,
      bots,
      related_notes,
      custom_html: customHtmlPath,
      bodyHtml,
      excerpt,
      permalink: `/radar/${slug}.html`
    })
  }

  return items
}

export async function buildRadar({
  radarDir = defaultRadarDir,
  outputDir = defaultOutputDir,
  publicRadarDir = defaultPublicRadarDir,
  skipFavicon = false
} = {}) {
  try {
    if (!skipFavicon) {
      await copyFavicon()
    }
    await rm(outputDir, { recursive: true, force: true })
    await rm(publicRadarDir, { recursive: true, force: true })
    await mkdir(outputDir, { recursive: true })
    await mkdir(publicRadarDir, { recursive: true })

    const [css, toolHoverAssets] = await Promise.all([
      getBlogCSS(),
      loadToolHoverAssets()
    ])

    const assetsSourceDir = join(radarDir, 'assets')
    await copyAssets(assetsSourceDir, join(outputDir, 'assets'))
    await copyAssets(assetsSourceDir, join(publicRadarDir, 'assets'))

    const parsed = await parseRadar({ radarDir })
    const published = []

    for (const item of parsed) {
      if (item.draft) {
        console.log(`⊘ Draft radar item skipped: ${item.file}`)
        continue
      }
      published.push(item)
    }

    published.sort((a, b) => b.date.localeCompare(a.date) || b.file.localeCompare(a.file))

    const manifest = []
    const commentsApiUrl = resolveCommentsApiUrl()
    for (const item of published) {
      const outFile = `${item.slug}.html`
      let html
      if (item.custom_html) {
        const rawCustomHtml = await readFile(item.custom_html, 'utf-8')
        const withAnalytics = injectGoogleAnalytics(rawCustomHtml)
        const withSocial = injectSocialMeta(withAnalytics, {
          type: 'article',
          title: item.title,
          description: item.excerpt || item.title,
          url: `${SITE_BASE}${item.permalink}`,
          imageUrl: `${SITE_BASE}/og/radar-${item.slug}.png`
        })
        const withFooter = injectStandaloneFooterActions(withSocial, { slug: item.slug })
        const withComments = injectCommentsSection(withFooter, {
          slug: item.permalink,
          apiUrl: commentsApiUrl
        })
        html = injectToolHoverCards(withComments, toolHoverAssets)
        console.log(`✓ Radar custom HTML: ${outFile}`)
      } else {
        const rawGeneratedHtml = generateRadarPageHTML(item, css)
        const withComments = injectCommentsSection(rawGeneratedHtml, {
          slug: item.permalink,
          apiUrl: commentsApiUrl
        })
        html = injectToolHoverCards(withComments, toolHoverAssets)
        console.log(`✓ Radar generated: ${outFile}`)
      }

      await writeFile(join(outputDir, outFile), html, 'utf-8')
      await writeFile(join(publicRadarDir, outFile), html, 'utf-8')

      manifest.push({
        title: item.title,
        slug: item.slug,
        anchor: item.anchor,
        date: item.date,
        url: item.url,
        source: item.source,
        tags: item.tags,
        ...(item.bots.length > 0 && { bots: item.bots }),
        ...(item.related_notes.length > 0 && { related_notes: item.related_notes }),
        bodyHtml: item.bodyHtml,
        excerpt: item.excerpt,
        permalink: item.permalink
      })
    }

    const manifestJson = JSON.stringify(manifest, null, 2)
    await writeFile(join(outputDir, 'manifest.json'), manifestJson, 'utf-8')
    await writeFile(join(publicRadarDir, 'manifest.json'), manifestJson, 'utf-8')
    console.log(`✓ Generated radar manifest (${manifest.length} item(s))`)
  } catch (error) {
    console.error('Error building radar:', error)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildRadar()
}
