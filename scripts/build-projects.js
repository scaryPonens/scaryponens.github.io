import { readdir, readFile, mkdir, writeFile, rm } from 'fs/promises'
import { join, basename, extname } from 'path'
import { pathToFileURL } from 'url'
import matter from 'gray-matter'
import {
  projectRoot,
  SITE_BASE,
  getMarked,
  escapeHtml,
  normalizeDate,
  copyFavicon,
  getBlogCSS,
  copyAssets,
  googleAnalyticsHeadHtml,
  socialMetaHeadHtml,
  googleFontsHeadHtml,
  themeInitScriptHtml,
  standaloneTopbarHtml,
  themeToggleScriptHtml,
  copyPermalinkScriptHtml,
  entryFooterHtml
} from './lib/content-utils.js'

const projectsDir = join(projectRoot, 'projects')
const outputDir = join(projectRoot, 'dist', 'projects')
const publicProjectsDir = join(projectRoot, 'public', 'projects')

const marked = getMarked()

export function generateHTML(
  title,
  content,
  css,
  slug,
  { unlisted = false, excerpt = '', filename = null } = {}
) {
  const GISCUS_REPO = 'scaryPonens/scaryponens.github.io'
  const GISCUS_REPO_ID = 'MDEwOlJlcG9zaXRvcnk1ODIxMzc2MQ=='
  const GISCUS_CATEGORY = 'Comments'
  const GISCUS_CATEGORY_ID = 'DIC_kwDOA3hFgc4C1xNm'
  const GISCUS_MAPPING = 'pathname'

  const robotsMeta = unlisted ? '\n  <meta name="robots" content="noindex">' : ''
  const outFilename = filename || `${slug}.html`
  const canonicalUrl = `${SITE_BASE}/projects/${outFilename}`
  const ogImageUrl = unlisted
    ? `${SITE_BASE}/og/home.png`
    : `${SITE_BASE}/og/project-${slug}.png`
  const description = excerpt || title

  return `<!DOCTYPE html>
<html lang="en">
<head>
${googleAnalyticsHeadHtml('  ')}
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="article:slug" content="${escapeHtml(slug)}">${robotsMeta}
  <title>${escapeHtml(title)} — Reuben Peter-Paul</title>
${socialMetaHeadHtml({
  type: 'article',
  title,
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
  <div class="markdown-body" data-article-slug="${escapeHtml(slug)}">
${standaloneTopbarHtml('/')}
${content}
${entryFooterHtml({ slug })}
    <div class="comments-section">
      <h2>Comments</h2>
      <div class="giscus-container"></div>
      <script src="https://giscus.app/client.js"
        data-repo="${GISCUS_REPO}"
        data-repo-id="${GISCUS_REPO_ID}"
        data-category="${GISCUS_CATEGORY}"
        data-category-id="${GISCUS_CATEGORY_ID}"
        data-mapping="${GISCUS_MAPPING}"
        data-strict="0"
        data-reactions-enabled="1"
        data-emit-metadata="0"
        data-input-position="top"
        data-theme="preferred_color_scheme"
        data-lang="en"
        data-loading="lazy"
        crossorigin="anonymous"
        async>
      </script>
    </div>
  </div>
${copyPermalinkScriptHtml()}
${themeToggleScriptHtml()}
</body>
</html>`
}

export async function parseProjects({ dir = projectsDir } = {}) {
  let dirents = []
  try {
    dirents = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }

  const markdownFiles = dirents
    .filter(entry => entry.isFile() && extname(entry.name) === '.md')
    .map(entry => entry.name)
    .sort()

  const entries = []

  for (const file of markdownFiles) {
    const filePath = join(dir, file)
    const rawMarkdown = await readFile(filePath, 'utf-8')
    const { data, content } = matter(rawMarkdown)

    const draft = Boolean(data.draft)
    const archived = Boolean(data.archived)
    const unlisted = Boolean(data.unlisted)

    if (draft || archived) {
      entries.push({ file, draft, archived, unlisted })
      continue
    }

    const htmlContent = marked.parse(content)

    let title = data.title
    if (!title) {
      const titleMatch = content.match(/^#\s+(.+)$/m)
      title = titleMatch ? titleMatch[1] : basename(file, '.md')
    }

    let excerpt = data.tldr ?? data.excerpt ?? ''
    if (!excerpt) {
      const contentAfterTitle = content.replace(/^#\s+.+?\n+/, '')
      const firstParagraphMatch = contentAfterTitle.match(/^(.+?)(?:\n\n|\n#|$)/s)
      if (firstParagraphMatch) {
        excerpt = firstParagraphMatch[1]
          .replace(/\[([^\]]+)\]\([^\)]+\)/g, '$1')
          .replace(/[#*`_~]/g, '')
          .replace(/\n+/g, ' ')
          .trim()
      }
      if (!excerpt) {
        excerpt = contentAfterTitle.replace(/[#*`_~]/g, '').substring(0, 150).trim() + '...'
      }
    }

    const rawDate = data.date_started ?? data.started
    const parsedDate = rawDate ? new Date(rawDate) : null
    const date_started = parsedDate && !isNaN(parsedDate.getTime()) ? parsedDate.toISOString() : null
    const date = normalizeDate(rawDate)
    const year = parsedDate && !isNaN(parsedDate.getTime()) ? String(parsedDate.getUTCFullYear()) : null
    const stack = data.stack ? String(data.stack).trim() : null

    const slug = basename(file, '.md')
    const filename = `${slug}.html`

    entries.push({
      file,
      draft: false,
      archived: false,
      unlisted,
      title,
      slug,
      excerpt,
      filename,
      date,
      date_started,
      year,
      stack,
      htmlContent
    })
  }

  return entries
}

export async function buildProjects() {
  try {
    await copyFavicon()
    await rm(outputDir, { recursive: true, force: true })
    await rm(publicProjectsDir, { recursive: true, force: true })
    await mkdir(outputDir, { recursive: true })
    await mkdir(publicProjectsDir, { recursive: true })

    const css = await getBlogCSS()

    const assetsSourceDir = join(projectsDir, 'assets')
    await copyAssets(assetsSourceDir, join(outputDir, 'assets'))
    await copyAssets(assetsSourceDir, join(publicProjectsDir, 'assets'))

    const entries = await parseProjects()
    if (entries.length === 0) {
      console.log('No markdown files found in projects/ directory')
      await writeFile(join(outputDir, 'manifest.json'), '[]', 'utf-8')
      await writeFile(join(publicProjectsDir, 'manifest.json'), '[]', 'utf-8')
      return
    }

    console.log(`Processing ${entries.length} project markdown file(s)...`)

    const projectsManifest = []

    for (const entry of entries) {
      if (entry.draft || entry.archived) {
        console.log(`⊘ ${entry.archived ? 'Archived' : 'Draft'} project skipped: ${entry.file}`)
        continue
      }

      const html = generateHTML(entry.title, entry.htmlContent, css, entry.slug, {
        unlisted: entry.unlisted,
        excerpt: entry.excerpt,
        filename: entry.filename
      })

      await writeFile(join(outputDir, entry.filename), html, 'utf-8')
      await writeFile(join(publicProjectsDir, entry.filename), html, 'utf-8')

      if (entry.unlisted) {
        console.log(`⊘ Unlisted project (HTML generated, omitted from manifest): ${entry.filename}`)
        continue
      }

      projectsManifest.push({
        title: entry.title,
        slug: entry.slug,
        excerpt: entry.excerpt,
        filename: entry.filename,
        date_started: entry.date_started,
        year: entry.year,
        stack: entry.stack
      })

      console.log(`✓ Generated: ${entry.filename}`)
    }

    projectsManifest.sort((a, b) => {
      const timeA = a.date_started ? new Date(a.date_started).getTime() : 0
      const timeB = b.date_started ? new Date(b.date_started).getTime() : 0
      if (timeA !== timeB) return timeB - timeA
      return a.title.localeCompare(b.title)
    })

    const manifestJson = JSON.stringify(projectsManifest, null, 2)
    await writeFile(join(outputDir, 'manifest.json'), manifestJson, 'utf-8')
    await writeFile(join(publicProjectsDir, 'manifest.json'), manifestJson, 'utf-8')
    console.log(`✓ Generated projects manifest (${projectsManifest.length} listed)`)
  } catch (error) {
    console.error('Error building projects:', error)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildProjects()
}
