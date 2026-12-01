import { mkdir, writeFile } from 'fs/promises'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { projectRoot, SITE_BASE, escapeXml } from './lib/content-utils.js'
import { parseThoughts } from './build-thoughts.js'
import { parseRadar } from './build-radar.js'
import { parseProjects } from './build-projects.js'

export function collectSitemapEntries({ thoughts = [], radarItems = [], projects = [], siteBase = SITE_BASE } = {}) {
  const base = siteBase.replace(/\/+$/, '')

  const radarUrls = radarItems
    .filter(item => !item.draft && item.permalink)
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.slug.localeCompare(b.slug))
    .map(item => ({
      loc: `${base}${item.permalink}`,
      lastmod: item.date || null
    }))

  const blogUrls = thoughts
    .filter(entry => !entry.draft && !entry.archived && !entry.unlisted && !entry.external_url && entry.filename)
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.slug.localeCompare(b.slug))
    .map(entry => ({
      loc: `${base}/blog/${entry.filename}`,
      lastmod: entry.date || null
    }))

  const projectUrls = projects
    .filter(entry => !entry.draft && !entry.archived && !entry.unlisted && entry.filename)
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.slug.localeCompare(b.slug))
    .map(entry => ({
      loc: `${base}/projects/${entry.filename}`,
      lastmod: entry.date || null
    }))

  const allDates = [...radarUrls, ...blogUrls, ...projectUrls]
    .map(u => u.lastmod)
    .filter(d => Boolean(d && /^\d{4}-\d{2}-\d{2}$/.test(d)))
    .sort()

  const latestDate = allDates.length > 0 ? allDates[allDates.length - 1] : null

  return [
    {
      loc: `${base}/`,
      lastmod: latestDate
    },
    ...radarUrls,
    ...blogUrls,
    ...projectUrls
  ]
}

export function generateSitemapXml(entries) {
  const urlsXml = entries
    .map(entry => {
      const lastmodXml = entry.lastmod ? `\n    <lastmod>${escapeXml(entry.lastmod)}</lastmod>` : ''
      return `  <url>\n    <loc>${escapeXml(entry.loc)}</loc>${lastmodXml}\n  </url>`
    })
    .join('\n')

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urlsXml}
</urlset>
`
}

export function generateRobotsTxt(siteBase = SITE_BASE) {
  const base = siteBase.replace(/\/+$/, '')
  return `User-agent: *
Allow: /

Sitemap: ${base}/sitemap.xml
`
}

export async function buildSitemap({
  distDir = join(projectRoot, 'dist'),
  publicDir = join(projectRoot, 'public')
} = {}) {
  try {
    const [thoughts, radarItems, projects] = await Promise.all([
      parseThoughts(),
      parseRadar(),
      parseProjects()
    ])

    const entries = collectSitemapEntries({ thoughts, radarItems, projects })
    const sitemapXml = generateSitemapXml(entries)
    const robotsTxt = generateRobotsTxt()

    await mkdir(distDir, { recursive: true })
    await mkdir(publicDir, { recursive: true })

    await Promise.all([
      writeFile(join(distDir, 'sitemap.xml'), sitemapXml, 'utf-8'),
      writeFile(join(publicDir, 'sitemap.xml'), sitemapXml, 'utf-8'),
      writeFile(join(distDir, 'robots.txt'), robotsTxt, 'utf-8'),
      writeFile(join(publicDir, 'robots.txt'), robotsTxt, 'utf-8')
    ])

    console.log(`✓ Generated sitemap.xml (${entries.length} URL(s)) and robots.txt`)
    return { entries, sitemapXml, robotsTxt }
  } catch (error) {
    console.error('Error building sitemap and robots.txt:', error)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildSitemap()
}
