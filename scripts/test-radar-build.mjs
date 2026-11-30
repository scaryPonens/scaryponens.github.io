#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as cheerio from 'cheerio'
import { parseAst } from 'rollup/parseAst'
import { projectRoot, SITE_BASE } from './lib/content-utils.js'
import { parseRadar, buildRadar } from './build-radar.js'

const EXPECTED_VERBATIM_NOTES = {
  'credential-audit':
    'Lists the access an agent could use, derived from environment variable names, connectors/MCP servers and signed-in CLIs. Read-only; never prints secret values.',
  'orca-with-bots':
    "I'm currently using Orca with bots, best set up to date!",
  'shape-up':
    "This book basically covers what I've been trying to develop into a practice.",
  'coding-was-the-pickaxe':
    'Kind of sums it up.'
}

async function main() {
  const tempRoot = await mkdtemp(join(tmpdir(), 'radar-build-test-'))

  try {
    console.log('1. Verifying buildRadar() with generated pages, custom_html, related_notes, hover cards, and assets...')
    const tempRadarDir = join(tempRoot, 'radar')
    const tempDistRadar = join(tempRoot, 'dist-radar')
    const tempPubRadar = join(tempRoot, 'pub-radar')

    await mkdir(join(tempRadarDir, 'assets'), { recursive: true })
    await writeFile(join(tempRadarDir, 'assets', 'sample.txt'), 'radar-asset-ok', 'utf-8')

    // Generated entry (no custom_html) with inline tool token and related_notes
    await writeFile(
      join(tempRadarDir, '2026-11-28-generated-sample.md'),
      [
        '---',
        'title: "Generated Sample"',
        'date: 2026-11-28',
        'url: https://orca.dev/',
        'tags: [agents, tooling]',
        'related_notes:',
        '  - title: "Coding agents edit files. Coordinators hold the thread."',
        '    url: /blog/20261124-orca-with-bots.html',
        '    date: 2026-11-24',
        '    status: draft',
        '---',
        '',
        'Quick note mentioning `Orca` and `gh` directly.'
      ].join('\n'),
      'utf-8'
    )

    // Custom HTML entry
    await writeFile(
      join(tempRadarDir, '2026-11-29-custom-sample.html'),
      [
        '<!doctype html>',
        '<html lang="en">',
        '<head><meta charset="utf-8"><title>Custom Sample</title></head>',
        '<body><main class="page"><div class="radar-verbatim"><p>Testing <code>Pi</code> hover card.</p></div></main></body>',
        '</html>'
      ].join('\n'),
      'utf-8'
    )
    await writeFile(
      join(tempRadarDir, '2026-11-29-custom-sample.md'),
      [
        '---',
        'title: "Custom Sample"',
        'date: 2026-11-29',
        'url: https://pi.dev/',
        'source: pi.dev',
        'tags: [agents]',
        'custom_html: "2026-11-29-custom-sample.html"',
        '---',
        '',
        'Verbatim note for custom sample.'
      ].join('\n'),
      'utf-8'
    )

    await buildRadar({
      radarDir: tempRadarDir,
      outputDir: tempDistRadar,
      publicRadarDir: tempPubRadar,
      skipFavicon: true
    })

    // Asset copied to both dist and public
    assert.equal(await readFile(join(tempDistRadar, 'assets', 'sample.txt'), 'utf-8'), 'radar-asset-ok')
    assert.equal(await readFile(join(tempPubRadar, 'assets', 'sample.txt'), 'utf-8'), 'radar-asset-ok')

    // Generated HTML has hover cards + related_notes + external source
    const genHtml = await readFile(join(tempDistRadar, 'generated-sample.html'), 'utf-8')
    const $gen = cheerio.load(genHtml)
    assert.equal($gen('head style[data-tool-hover-card]').length, 1, 'Generated radar HTML missing hover card CSS')
    assert.equal($gen('body script#tool-glossary').length, 1, 'Generated radar HTML missing tool-glossary JSON')
    assert.equal($gen('.radar-related-card').attr('href'), '/blog/20261124-orca-with-bots.html')
    assert($gen('.radar-related-title').text().includes('Coding agents edit files.'))
    assert.equal($gen('.radar-related-card .draft-badge').text().trim(), 'DRAFT')

    // Custom HTML has hover cards injected & written under slug filename
    const custHtml = await readFile(join(tempDistRadar, 'custom-sample.html'), 'utf-8')
    const $cust = cheerio.load(custHtml)
    assert.equal($cust('head style[data-tool-hover-card]').length, 1, 'Custom radar HTML missing hover card CSS')
    assert.equal($cust('body script#tool-glossary').length, 1, 'Custom radar HTML missing tool-glossary JSON')

    // Manifest check
    const manifest = JSON.parse(await readFile(join(tempDistRadar, 'manifest.json'), 'utf-8'))
    assert.equal(manifest.length, 2)
    assert.equal(manifest[0].slug, 'custom-sample')
    assert.equal(manifest[0].permalink, '/radar/custom-sample.html')
    assert.equal(manifest[1].slug, 'generated-sample')
    assert.equal(manifest[1].source, 'orca.dev')
    assert.equal(manifest[1].related_notes.length, 1)
    console.log('   ✓ Generated + custom_html + related_notes + assets + hover card injection verified')

    console.log('2. Verifying safety guardrails (path traversal & forbidden "field note" source)...')
    const badTraversalDir = join(tempRoot, 'bad-traversal')
    await mkdir(badTraversalDir, { recursive: true })
    await writeFile(
      join(badTraversalDir, '2026-11-30-escape.md'),
      '---\ntitle: Escape\ncustom_html: "../outside.html"\n---\nBody\n',
      'utf-8'
    )
    await assert.rejects(
      () => parseRadar({ radarDir: badTraversalDir }),
      /custom_html must stay within radar\//
    )

    const badSourceDir = join(tempRoot, 'bad-source')
    await mkdir(badSourceDir, { recursive: true })
    await writeFile(
      join(badSourceDir, '2026-11-30-bad-src.md'),
      '---\ntitle: Bad Source\nurl: https://orca.dev/\nsource: field note\n---\nBody\n',
      'utf-8'
    )
    await assert.rejects(
      () => parseRadar({ radarDir: badSourceDir }),
      /never "field note"/
    )
    console.log('   ✓ Path traversal and "field note" source cleanly rejected')

    console.log('3. Verifying live repository radar entries & invariants...')
    const liveItems = await parseRadar()
    assert(liveItems.length >= 4, `Expected >=4 live radar items, got ${liveItems.length}`)

    for (const item of liveItems) {
      if (item.draft) continue
      assert(item.permalink === `/radar/${item.slug}.html`, `Unexpected permalink for ${item.slug}`)
      assert(item.url && /^https:\/\//i.test(item.url), `Radar item ${item.slug} must have external https:// url, got ${item.url}`)
      assert(item.source && item.source.toLowerCase() !== 'field note', `Invalid source for ${item.slug}: ${item.source}`)

      if (EXPECTED_VERBATIM_NOTES[item.slug]) {
        assert.equal(
          item.excerpt,
          EXPECTED_VERBATIM_NOTES[item.slug],
          `Verbatim note mismatch in radar/*.md for ${item.slug}`
        )
      }

      if (item.custom_html) {
        const rawHtml = await readFile(item.custom_html, 'utf-8')
        assert(!/\bclaims?\b/i.test(rawHtml), `Forbidden "claims" term found in ${item.custom_html}`)
        if (EXPECTED_VERBATIM_NOTES[item.slug]) {
          assert(
            rawHtml.includes(EXPECTED_VERBATIM_NOTES[item.slug]),
            `Custom HTML for ${item.slug} must include exact verbatim note`
          )
        }
        const $raw = cheerio.load(rawHtml)
        assert.equal(
          $raw('a.standalone-back, a.back-link').attr('href'),
          `/#${item.anchor}`,
          `Back-link in ${item.slug} should point to /#${item.anchor}`
        )
        assert($raw('footer.entry-footer').length === 1, `Missing entryFooterHtml() in ${item.slug}`)
        if (item.related_notes && item.related_notes.some(n => n.status === 'draft')) {
          const draftNotesCount = item.related_notes.filter(n => n.status === 'draft').length
          assert.equal(
            $raw('.related-card .draft-badge').length,
            draftNotesCount,
            `Expected ${draftNotesCount} DRAFT badge(s) on Related Field Notes in ${item.slug}`
          )
        }
        $raw('body script:not([type="application/json"])').each((_, el) => {
          const js = $raw(el).html()
          if (js && js.trim()) parseAst(js)
        })
      }
    }

    const radarFiles = await readdir(join(projectRoot, 'radar'))
    for (const f of radarFiles) {
      if (!f.endsWith('.md') && !f.endsWith('.html')) continue
      const txt = await readFile(join(projectRoot, 'radar', f), 'utf-8')
      assert(!/\bclaims?\b/i.test(txt), `Forbidden "claims" term found in radar/${f}`)
    }

    console.log(`   ✓ Live radar entries (${liveItems.length}) verified against URL, verbatim note, JS AST, and no-claims invariants`)
    console.log('\nAll radar build verification checks passed!')
  } finally {
    await rm(tempRoot, { recursive: true, force: true })
  }
}

await main()
