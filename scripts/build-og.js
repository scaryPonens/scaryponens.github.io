import { readFile, mkdir, writeFile, rm } from 'fs/promises'
import { join } from 'path'
import { pathToFileURL } from 'url'
import satori from 'satori'
import { Resvg } from '@resvg/resvg-js'
import { projectRoot } from './lib/content-utils.js'
import { parseThoughts } from './build-thoughts.js'
import { parseRadar } from './build-radar.js'
import { parseProjects } from './build-projects.js'

export const OG_WIDTH = 1200
export const OG_HEIGHT = 630

const PALETTE = {
  bgOuter: '#1d2021',
  bgCard: '#282828',
  border: '#504945',
  rule: '#665c54',
  textPrimary: '#ebdbb2',
  textSecondary: '#d5c4a1',
  textFaint: '#a89984',
  accent: '#fe8019',
  draftFg: '#f09a3e',
  draftBorder: 'rgba(240, 154, 62, 0.45)',
  draftBg: 'rgba(240, 154, 62, 0.11)'
}

let cachedFontsPromise = null

export async function loadOgFonts() {
  if (!cachedFontsPromise) {
    cachedFontsPromise = (async () => {
      const fontBase = join(projectRoot, 'node_modules', '@fontsource')
      const [
        newsreaderRegular,
        newsreaderMedium,
        interSemiBold,
        interBold,
        monoRegular,
        monoMedium
      ] = await Promise.all([
        readFile(join(fontBase, 'newsreader', 'files', 'newsreader-latin-400-normal.woff')),
        readFile(join(fontBase, 'newsreader', 'files', 'newsreader-latin-500-normal.woff')),
        readFile(join(fontBase, 'inter', 'files', 'inter-latin-600-normal.woff')),
        readFile(join(fontBase, 'inter', 'files', 'inter-latin-700-normal.woff')),
        readFile(join(fontBase, 'ibm-plex-mono', 'files', 'ibm-plex-mono-latin-400-normal.woff')),
        readFile(join(fontBase, 'ibm-plex-mono', 'files', 'ibm-plex-mono-latin-500-normal.woff'))
      ])

      return [
        { name: 'Newsreader', data: newsreaderRegular, weight: 400, style: 'normal' },
        { name: 'Newsreader', data: newsreaderMedium, weight: 500, style: 'normal' },
        { name: 'Inter', data: interSemiBold, weight: 600, style: 'normal' },
        { name: 'Inter', data: interBold, weight: 700, style: 'normal' },
        { name: 'IBM Plex Mono', data: monoRegular, weight: 400, style: 'normal' },
        { name: 'IBM Plex Mono', data: monoMedium, weight: 500, style: 'normal' }
      ]
    })()
  }
  return cachedFontsPromise
}

function pickTitleTypography(title) {
  const len = String(title || '').length
  if (len <= 26) {
    return { fontSize: 72, lineHeight: 1.08 }
  }
  if (len <= 48) {
    return { fontSize: 62, lineHeight: 1.11 }
  }
  if (len <= 76) {
    return { fontSize: 54, lineHeight: 1.14 }
  }
  return { fontSize: 46, lineHeight: 1.16 }
}

function h(type, props, ...children) {
  const flatChildren = children.flat().filter(c => c !== null && c !== undefined && c !== false)
  return {
    type,
    props: {
      ...(props || {}),
      children: flatChildren.length === 1 ? flatChildren[0] : flatChildren
    }
  }
}

export function buildCardTree({ kicker, title, metaLeft = null, isDraft = false }) {
  const { fontSize, lineHeight } = pickTitleTypography(title)

  const draftBadge = isDraft
    ? h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            fontFamily: 'IBM Plex Mono',
            fontWeight: 500,
            fontSize: 15,
            letterSpacing: '0.1em',
            color: PALETTE.draftFg,
            backgroundColor: PALETTE.draftBg,
            border: `1.5px solid ${PALETTE.draftBorder}`,
            borderRadius: 4,
            padding: '4px 12px',
            marginLeft: 16
          }
        },
        'DRAFT'
      )
    : null

  const bottomChildren = metaLeft
    ? [
        h(
          'div',
          {
            style: {
              display: 'flex',
              fontFamily: 'IBM Plex Mono',
              fontWeight: 400,
              fontSize: 21,
              color: PALETTE.textFaint,
              letterSpacing: '0.01em'
            }
          },
          metaLeft
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              fontFamily: 'IBM Plex Mono',
              fontWeight: 500,
              fontSize: 21,
              color: PALETTE.textSecondary,
              letterSpacing: '0.01em'
            }
          },
          'reubenpeterpaul.com'
        )
      ]
    : [
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              fontFamily: 'IBM Plex Mono',
              fontWeight: 500,
              fontSize: 21,
              color: PALETTE.textSecondary,
              letterSpacing: '0.01em'
            }
          },
          'reubenpeterpaul.com'
        )
      ]

  const outerPadX = 32
  const outerPadY = 28
  const cardWidth = OG_WIDTH - outerPadX * 2
  const cardHeight = OG_HEIGHT - outerPadY * 2
  const contentWidth = cardWidth - 68 * 2 - 4

  return h(
    'div',
    {
      style: {
        width: OG_WIDTH,
        height: OG_HEIGHT,
        display: 'flex',
        flexDirection: 'column',
        padding: `${outerPadY}px ${outerPadX}px`,
        backgroundColor: PALETTE.bgOuter
      }
    },
    h(
      'div',
      {
        style: {
          width: cardWidth,
          height: cardHeight,
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: PALETTE.bgCard,
          border: `1.5px solid ${PALETTE.border}`
        }
      },
      // Crisp top amber/rust editorial bar along inner plate
      h('div', {
        style: {
          width: '100%',
          height: 5,
          backgroundColor: PALETTE.accent
        }
      }),
      // Inner padded body
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            flexGrow: 1,
            padding: '48px 68px 44px 68px'
          }
        },
        // Top kicker row
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              width: contentWidth
            }
          },
          h('div', {
            style: {
              width: 10,
              height: 10,
              backgroundColor: PALETTE.accent,
              marginRight: 14
            }
          }),
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontFamily: 'Inter',
                fontWeight: 700,
                fontSize: 18,
                letterSpacing: '0.14em',
                color: PALETTE.textSecondary
              }
            },
            kicker
          ),
          draftBadge
        ),
        // Main verbatim editorial title
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              flexGrow: 1,
              paddingTop: 20,
              paddingBottom: 20,
              width: contentWidth
            }
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                fontFamily: 'Newsreader',
                fontWeight: 400,
                fontSize,
                lineHeight,
                letterSpacing: '-0.022em',
                color: PALETTE.textPrimary
              }
            },
            title
          )
        ),
        // Bottom metadata rule + bar
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              width: contentWidth
            }
          },
          h('div', {
            style: {
              width: contentWidth,
              height: 1,
              backgroundColor: PALETTE.rule,
              marginBottom: 22
            }
          }),
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: metaLeft ? 'space-between' : 'flex-end',
                width: contentWidth
              }
            },
            ...bottomChildren
          )
        )
      )
    )
  )
}

export async function renderOgCardPng(cardSpec, fonts) {
  const activeFonts = fonts || (await loadOgFonts())
  const tree = buildCardTree(cardSpec)
  const svg = await satori(tree, {
    width: OG_WIDTH,
    height: OG_HEIGHT,
    fonts: activeFonts
  })
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: OG_WIDTH },
    font: { loadSystemFonts: false }
  })
  return resvg.render().asPng()
}

export function collectOgCardSpecs({ thoughts = [], radarItems = [], projects = [] } = {}) {
  const specs = [
    {
      filename: 'home.png',
      kicker: 'REUBEN PETER-PAUL',
      title: 'Working radar & field notes',
      metaLeft: null,
      isDraft: false
    }
  ]

  for (const item of radarItems) {
    if (item.draft) continue
    const metaParts = [item.date, item.source].filter(Boolean)
    specs.push({
      filename: `radar-${item.slug}.png`,
      kicker: 'WORTH LOOKING AT · RADAR',
      title: item.title,
      metaLeft: metaParts.join(' · ') || null,
      isDraft: false
    })
  }

  for (const entry of thoughts) {
    if (entry.draft || entry.archived || entry.unlisted || entry.external_url || !entry.filename) {
      continue
    }
    specs.push({
      filename: `blog-${entry.slug}.png`,
      kicker: 'FIELD NOTE',
      title: entry.title,
      metaLeft: entry.date || null,
      isDraft: entry.status === 'draft'
    })
  }

  for (const project of projects) {
    if (project.draft || project.archived || project.unlisted || !project.filename) {
      continue
    }
    specs.push({
      filename: `project-${project.slug}.png`,
      kicker: 'PROJECTS',
      title: project.title,
      metaLeft: null,
      isDraft: false
    })
  }

  return specs
}

export async function buildOg({
  distOgDir = join(projectRoot, 'dist', 'og'),
  publicOgDir = join(projectRoot, 'public', 'og')
} = {}) {
  try {
    const [fonts, thoughts, radarItems, projects] = await Promise.all([
      loadOgFonts(),
      parseThoughts(),
      parseRadar(),
      parseProjects()
    ])

    await rm(distOgDir, { recursive: true, force: true })
    await rm(publicOgDir, { recursive: true, force: true })
    await mkdir(distOgDir, { recursive: true })
    await mkdir(publicOgDir, { recursive: true })

    const specs = collectOgCardSpecs({ thoughts, radarItems, projects })

    for (const spec of specs) {
      const pngBuffer = await renderOgCardPng(spec, fonts)
      await Promise.all([
        writeFile(join(distOgDir, spec.filename), pngBuffer),
        writeFile(join(publicOgDir, spec.filename), pngBuffer)
      ])
    }

    console.log(`✓ Generated ${specs.length} OpenGraph PNG card(s) (1200×630)`)
    return specs
  } catch (error) {
    console.error('Error building OpenGraph cards:', error)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildOg()
}
