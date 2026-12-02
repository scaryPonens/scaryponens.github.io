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
  absoluteUrlsInHtml,
  copyFavicon,
  getBlogCSS,
  copyAssets,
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
  injectStandaloneFooterActions
} from './lib/content-utils.js'

const thoughtsDir = join(projectRoot, 'thoughts')
const outputDir = join(projectRoot, 'dist', 'blog')
const publicBlogDir = join(projectRoot, 'public', 'blog')
const toolGlossaryPath = join(thoughtsDir, 'tool-glossary.json')
const toolHoverCssPath = join(projectRoot, 'scripts', 'lib', 'tool-hover-card.css')
const toolHoverJsPath = join(projectRoot, 'scripts', 'lib', 'tool-hover-card.js')

const marked = getMarked()

export async function loadToolHoverAssets() {
  const [rawGlossary, hoverCss, hoverJs] = await Promise.all([
    readFile(toolGlossaryPath, 'utf-8'),
    readFile(toolHoverCssPath, 'utf-8'),
    readFile(toolHoverJsPath, 'utf-8')
  ])

  const parsedGlossary = JSON.parse(rawGlossary)
  if (!parsedGlossary || !Array.isArray(parsedGlossary.tools) || parsedGlossary.tools.length === 0) {
    throw new Error('thoughts/tool-glossary.json must contain a non-empty "tools" array')
  }
  for (const item of parsedGlossary.tools) {
    if (!item.id || !Array.isArray(item.tokens) || item.tokens.length === 0 || !item.description) {
      throw new Error(`Invalid tool glossary entry: ${JSON.stringify(item)}`)
    }
    if (item.url !== null && item.url !== undefined && !/^https:\/\//i.test(String(item.url))) {
      throw new Error(`Tool glossary URL for "${item.id}" must use https:// or be null: ${item.url}`)
    }
  }

  const compactGlossary = JSON.stringify(parsedGlossary).replace(/<\//g, '<\\/')
  const headStyleBlock = `\n  <style data-tool-hover-card>\n${hoverCss.trim()}\n  </style>\n`
  const bodyScriptBlock =
    `\n  <script id="tool-glossary" type="application/json" data-tool-hover-card>${compactGlossary}</script>` +
    `\n  <script data-tool-hover-card>\n${hoverJs.trim()}\n  </script>\n`

  return { headStyleBlock, bodyScriptBlock }
}

export function injectToolHoverCards(rawHtml, { headStyleBlock, bodyScriptBlock }) {
  if (rawHtml.includes('data-tool-hover-card')) {
    return rawHtml
  }

  let out = rawHtml
  const headCloseMatch = out.match(/<\/head>/i)
  if (headCloseMatch && headCloseMatch.index !== undefined) {
    out = out.slice(0, headCloseMatch.index) + headStyleBlock + out.slice(headCloseMatch.index)
  } else {
    out = headStyleBlock + out
  }

  const bodyCloseIdx = out.toLowerCase().lastIndexOf('</body>')
  if (bodyCloseIdx !== -1) {
    out = out.slice(0, bodyCloseIdx) + bodyScriptBlock + out.slice(bodyCloseIdx)
  } else {
    out = out + bodyScriptBlock
  }

  return out
}

export function generateHTML(
  title,
  content,
  css,
  slug,
  { unlisted = false, status = null, excerpt = '', filename = null } = {}
) {
  const GISCUS_REPO = 'scaryPonens/scaryponens.github.io'
  const GISCUS_REPO_ID = 'MDEwOlJlcG9zaXRvcnk1ODIxMzc2MQ=='
  const GISCUS_CATEGORY = 'Comments'
  const GISCUS_CATEGORY_ID = 'DIC_kwDOA3hFgc4C1xNm'
  const GISCUS_MAPPING = 'pathname'

  const robotsMeta = unlisted ? '\n  <meta name="robots" content="noindex">' : ''
  const draftBanner = status === 'draft'
    ? '\n    <div class="entry-status-row"><span class="draft-badge">DRAFT</span></div>'
    : ''
  const outFilename = filename || `${slug}.html`
  const canonicalUrl = `${SITE_BASE}/blog/${outFilename}`
  const ogImageUrl = unlisted
    ? `${SITE_BASE}/og/home.png`
    : `${SITE_BASE}/og/blog-${slug}.png`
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
${standaloneTopbarHtml('/')}${draftBanner}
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

export async function parseThoughts() {
  let dirents = []
  try {
    dirents = await readdir(thoughtsDir, { withFileTypes: true })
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
    const filePath = join(thoughtsDir, file)
    const rawMarkdown = await readFile(filePath, 'utf-8')
    const { data, content } = matter(rawMarkdown)

    const draft = Boolean(data.draft)
    const archived = Boolean(data.archived)
    const unlisted = Boolean(data.unlisted)
    const status = data.status ? String(data.status).trim().toLowerCase() : null

    if (draft || archived) {
      entries.push({ file, draft, archived, unlisted, status })
      continue
    }

    if (data.custom_html) {
      const customHtmlRel = String(data.custom_html).trim()
      const resolvedThoughtsDir = resolve(thoughtsDir)
      const customHtmlPath = resolve(resolvedThoughtsDir, customHtmlRel)
      if (!customHtmlPath.startsWith(resolvedThoughtsDir + sep)) {
        throw new Error(`custom_html must stay within thoughts/: ${customHtmlRel}`)
      }

      const title = data.title || basename(file, '.md')
      const date = normalizeDate(data.date) || new Date().toISOString().split('T')[0]
      const slug = basename(file, '.md')
      const excerpt = data.excerpt || ''
      const filename = basename(customHtmlRel)

      entries.push({
        file,
        title,
        slug,
        date,
        status,
        excerpt,
        filename,
        custom_html: customHtmlPath,
        external_url: null,
        draft: false,
        unlisted,
        htmlContent: null,
        rssContentHtml: null
      })
      continue
    }

    if (data.external_url) {
      const title = data.title || basename(file, '.md')
      const date = normalizeDate(data.date) || new Date().toISOString().split('T')[0]
      const excerpt = data.excerpt || ''

      entries.push({
        file,
        title,
        slug: basename(file, '.md'),
        date,
        status,
        excerpt,
        external_url: data.external_url,
        draft: false,
        unlisted,
        htmlContent: null,
        rssContentHtml: null
      })
      continue
    }

    const htmlContent = marked.parse(content)
    const titleMatch = content.match(/^#\s+(.+)$/m)
    let title = data.title || (titleMatch ? titleMatch[1] : basename(file, '.md'))

    let date = normalizeDate(data.date)
    let datePrefix = ''
    let slug = basename(file, '.md')

    if (!date) {
      const dateMatch1 = file.match(/^(\d{8})-(.+)$/)
      if (dateMatch1) {
        const dateStr = dateMatch1[1]
        date = `${dateStr.substring(0, 4)}-${dateStr.substring(4, 6)}-${dateStr.substring(6, 8)}`
        datePrefix = dateMatch1[1] + '-'
        slug = dateMatch1[2].replace(/\.md$/, '')
        if (title.startsWith(datePrefix)) title = title.substring(datePrefix.length)
      } else {
        const dateMatch2 = file.match(/^(\d{4})-(\d{2})-(\d{2})-(.+)$/)
        if (dateMatch2) {
          date = `${dateMatch2[1]}-${dateMatch2[2]}-${dateMatch2[3]}`
          datePrefix = `${dateMatch2[1]}-${dateMatch2[2]}-${dateMatch2[3]}-`
          slug = dateMatch2[4].replace(/\.md$/, '')
          if (title.startsWith(datePrefix)) title = title.substring(datePrefix.length)
        } else {
          const dateMatch3 = file.match(/(\d{4})-(\d{1,2})-(\d{1,2})/)
          if (dateMatch3) {
            date = `${dateMatch3[1]}-${dateMatch3[2].padStart(2, '0')}-${dateMatch3[3].padStart(2, '0')}`
          }
          slug = slug.replace(/\.md$/, '')
        }
      }
    }

    let excerpt = data.excerpt
    if (!excerpt) {
      const excerptMatch = content.match(/^#\s+.+?\n\n(.+?)(?:\n\n|$)/s)
      excerpt = excerptMatch
        ? excerptMatch[1].replace(/[#*`]/g, '').trim().substring(0, 150) + '...'
        : content.replace(/^#\s+.+?\n\n/, '').substring(0, 150).trim() + '...'
    }

    const filename = basename(file, '.md') + '.html'
    const entryDate = date || new Date().toISOString().split('T')[0]

    entries.push({
      file,
      title,
      slug,
      date: entryDate,
      status,
      excerpt,
      filename,
      external_url: null,
      draft: false,
      unlisted,
      htmlContent,
      rssContentHtml: absoluteUrlsInHtml(htmlContent, '/blog')
    })
  }

  return entries
}

export async function buildThoughts() {
  try {
    await copyFavicon()
    await rm(outputDir, { recursive: true, force: true })
    await rm(publicBlogDir, { recursive: true, force: true })
    await mkdir(outputDir, { recursive: true })
    await mkdir(publicBlogDir, { recursive: true })

    const [css, toolHoverAssets] = await Promise.all([
      getBlogCSS(),
      loadToolHoverAssets()
    ])

    const assetsSourceDir = join(thoughtsDir, 'assets')
    await copyAssets(assetsSourceDir, join(outputDir, 'assets'))
    await copyAssets(assetsSourceDir, join(publicBlogDir, 'assets'))

    const entries = await parseThoughts()
    if (entries.length === 0) {
      console.log('No markdown files found in thoughts/ directory')
      await writeFile(join(outputDir, 'manifest.json'), '[]', 'utf-8')
      await writeFile(join(publicBlogDir, 'manifest.json'), '[]', 'utf-8')
      return
    }

    console.log(`Processing ${entries.length} field note markdown file(s)...`)

    const blogManifest = []

    for (const entry of entries) {
      if (entry.draft || entry.archived) {
        console.log(`⊘ ${entry.archived ? 'Archived' : 'Draft'} skipped: ${entry.file}`)
        continue
      }

      if (entry.external_url) {
        if (entry.unlisted) {
          console.log(`⊘ Unlisted external skipped from manifest: ${entry.title}`)
          continue
        }
        blogManifest.push({
          title: entry.title,
          slug: entry.slug,
          date: entry.date,
          ...(entry.status && { status: entry.status }),
          excerpt: entry.excerpt,
          external_url: entry.external_url
        })
        console.log(`✓ External: ${entry.title}`)
        continue
      }

      if (entry.custom_html) {
        const rawCustomHtml = await readFile(entry.custom_html, 'utf-8')
        const canonicalUrl = `${SITE_BASE}/blog/${entry.filename}`
        const ogImageUrl = entry.unlisted
          ? `${SITE_BASE}/og/home.png`
          : `${SITE_BASE}/og/blog-${entry.slug}.png`
        const withAnalytics = injectGoogleAnalytics(rawCustomHtml)
        const withSocial = injectSocialMeta(withAnalytics, {
          type: 'article',
          title: entry.title,
          description: entry.excerpt || entry.title,
          url: canonicalUrl,
          imageUrl: ogImageUrl
        })
        const withFooter = injectStandaloneFooterActions(withSocial, { slug: entry.slug })
        const enhancedCustomHtml = injectToolHoverCards(withFooter, toolHoverAssets)
        await writeFile(join(outputDir, entry.filename), enhancedCustomHtml, 'utf-8')
        await writeFile(join(publicBlogDir, entry.filename), enhancedCustomHtml, 'utf-8')

        if (entry.unlisted) {
          console.log(`⊘ Unlisted custom HTML (copied, omitted from manifest/feed): ${entry.filename}`)
          continue
        }

        blogManifest.push({
          title: entry.title,
          slug: entry.slug,
          date: entry.date,
          ...(entry.status && { status: entry.status }),
          excerpt: entry.excerpt,
          filename: entry.filename
        })
        console.log(`✓ Custom HTML: ${entry.filename}`)
        continue
      }

      const rawGeneratedHtml = generateHTML(entry.title, entry.htmlContent, css, entry.slug, {
        unlisted: entry.unlisted,
        status: entry.status,
        excerpt: entry.excerpt,
        filename: entry.filename
      })
      const html = injectToolHoverCards(rawGeneratedHtml, toolHoverAssets)

      await writeFile(join(outputDir, entry.filename), html, 'utf-8')
      await writeFile(join(publicBlogDir, entry.filename), html, 'utf-8')

      if (entry.unlisted) {
        console.log(`⊘ Unlisted (HTML generated, omitted from manifest/feed): ${entry.filename}`)
        continue
      }

      blogManifest.push({
        title: entry.title,
        slug: entry.slug,
        date: entry.date,
        ...(entry.status && { status: entry.status }),
        excerpt: entry.excerpt,
        filename: entry.filename
      })
      console.log(`✓ Generated: ${entry.filename}`)
    }

    blogManifest.sort((a, b) => b.date.localeCompare(a.date) || b.slug.localeCompare(a.slug))

    const manifestJson = JSON.stringify(blogManifest, null, 2)
    await writeFile(join(outputDir, 'manifest.json'), manifestJson, 'utf-8')
    await writeFile(join(publicBlogDir, 'manifest.json'), manifestJson, 'utf-8')
    console.log(`✓ Generated blog manifest (${blogManifest.length} listed)`)
  } catch (error) {
    console.error('Error building thoughts:', error)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildThoughts()
}
