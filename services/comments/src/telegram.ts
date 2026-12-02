import type { ServiceConfig } from './config.js'
import type { PublicComment } from './db.js'
import { buildSignedModUrl } from './hmac.js'

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export interface TelegramAlertOptions {
  config: ServiceConfig
  serviceBaseUrl: string
  slug: string
  comment: PublicComment
  nowMs?: number
  fetchImpl?: typeof fetch
}

export async function sendTelegramModerationAlert(opts: TelegramAlertOptions): Promise<boolean> {
  const { config, serviceBaseUrl, slug, comment } = opts
  if (!config.telegramBotToken || !config.telegramChatId) {
    return false
  }

  const nowMs = opts.nowMs ?? Date.now()
  const fetchFn = opts.fetchImpl ?? fetch
  const pageUrl = `${config.siteBaseUrl}${slug}`

  const deleteUrl = buildSignedModUrl(
    serviceBaseUrl,
    { action: 'delete', id: comment.id, slug },
    config.hmacSecret,
    nowMs
  )
  const blockUrl = buildSignedModUrl(
    serviceBaseUrl,
    { action: 'block', id: comment.id, slug },
    config.hmacSecret,
    nowMs
  )
  const replyUrl = buildSignedModUrl(
    serviceBaseUrl,
    { action: 'reply', id: comment.id, slug },
    config.hmacSecret,
    nowMs
  )
  const pauseUrl = buildSignedModUrl(
    serviceBaseUrl,
    { action: 'pause' },
    config.hmacSecret,
    nowMs
  )

  const truncatedBody =
    comment.body.length > 1400 ? `${comment.body.slice(0, 1400)}…` : comment.body

  const text = [
    `<b>New note on reubenpeterpaul.com</b>`,
    `<a href="${escapeHtml(pageUrl)}">${escapeHtml(slug)}</a>`,
    ``,
    `<b>${escapeHtml(comment.authorName)}</b>`,
    escapeHtml(truncatedBody),
    ``,
    `<a href="${escapeHtml(deleteUrl)}">Delete</a> · ` +
      `<a href="${escapeHtml(blockUrl)}">Delete + Block IP</a> · ` +
      `<a href="${escapeHtml(replyUrl)}">Reply as Reuben</a> · ` +
      `<a href="${escapeHtml(pauseUrl)}">Pause Posting</a>`
  ].join('\n')

  const endpoint = `https://api.telegram.org/bot${config.telegramBotToken}/sendMessage`
  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: config.telegramChatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true
    })
  })

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`Telegram sendMessage failed (${res.status}): ${errText}`)
  }
  return true
}
