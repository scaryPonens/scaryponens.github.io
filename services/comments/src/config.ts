import { accessSync, constants, mkdirSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

export interface ServiceConfig {
  nodeEnv: string
  isProduction: boolean
  port: number
  dbPath: string
  allowEphemeralDb: boolean
  allowedOrigins: string[]
  primaryAllowedOrigin: string
  siteBaseUrl: string
  publicBaseUrl: string
  hmacSecret: string
  adminToken: string
  botApiToken: string
  orcaWebhookUrl: string
  powBits: number
  burstLimit5m: number
  telegramBotToken: string
  telegramChatId: string
  allowedSlugs: Set<string> | null
}

const SLUG_RE = /^\/(radar|blog)\/[a-z0-9-]+\.html$/
const DISALLOWED_EXACT_SLUGS = new Set(['/blog/404.html', '/radar/404.html'])

export function resolveConfig(env: NodeJS.ProcessEnv = process.env): ServiceConfig {
  const nodeEnv = (env.NODE_ENV || 'development').trim() || 'development'
  const isProduction = nodeEnv === 'production'
  const port = Number(env.PORT || 8787)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT value: ${env.PORT}`)
  }

  const rawDbPath = (env.COMMENTS_DB_PATH || '').trim()
  const dbPath = rawDbPath || (isProduction ? '/data/comments.sqlite' : './data/comments.sqlite')
  const allowEphemeralDb = String(env.ALLOW_EPHEMERAL_DB || '').trim().toLowerCase() === 'true'

  const rawAllowedOrigin = (env.ALLOWED_ORIGIN || 'https://reubenpeterpaul.com').trim()
  const allowedOrigins = rawAllowedOrigin
    .split(',')
    .map(item => item.trim().replace(/\/+$/, ''))
    .filter(Boolean)
  const primaryAllowedOrigin = allowedOrigins[0] || 'https://reubenpeterpaul.com'

  const siteBaseUrl = (env.SITE_BASE_URL || primaryAllowedOrigin).trim().replace(/\/+$/, '')
  const publicBaseUrl = (env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '')

  const rawHmacSecret = (env.HMAC_SECRET || '').trim()
  if (isProduction && !rawHmacSecret) {
    throw new Error(
      'Refusing to start in production: HMAC_SECRET environment variable must be set.'
    )
  }
  const hmacSecret = rawHmacSecret || 'dev-local-hmac-secret-not-for-production'

  const adminToken = (env.ADMIN_TOKEN || '').trim()
  const botApiToken = (env.BOT_API_TOKEN || '').trim()
  const orcaWebhookUrl = (env.ORCA_WEBHOOK_URL || '').trim()

  const rawPowBits = (env.POW_BITS ?? '').trim()
  const powBits = rawPowBits !== '' ? Number(rawPowBits) : isProduction ? 16 : 0
  if (!Number.isInteger(powBits) || powBits < 0 || powBits > 28) {
    throw new Error(`Invalid POW_BITS value: ${env.POW_BITS}`)
  }

  const rawBurstLimit = (env.BURST_LIMIT_5M ?? '').trim()
  const burstLimit5m = rawBurstLimit !== '' ? Number(rawBurstLimit) : 12
  if (!Number.isInteger(burstLimit5m) || burstLimit5m < 1) {
    throw new Error(`Invalid BURST_LIMIT_5M value: ${env.BURST_LIMIT_5M}`)
  }

  const telegramBotToken = (env.TELEGRAM_BOT_TOKEN || '').trim()
  const telegramChatId = (env.TELEGRAM_CHAT_ID || '').trim()

  const rawSlugsCsv = (env.ALLOWED_SLUGS_CSV || '').trim()
  const allowedSlugs = rawSlugsCsv
    ? new Set(
        rawSlugsCsv
          .split(',')
          .map(s => s.trim())
          .filter(Boolean)
      )
    : null

  return {
    nodeEnv,
    isProduction,
    port,
    dbPath,
    allowEphemeralDb,
    allowedOrigins,
    primaryAllowedOrigin,
    siteBaseUrl,
    publicBaseUrl,
    hmacSecret,
    adminToken,
    botApiToken,
    orcaWebhookUrl,
    powBits,
    burstLimit5m,
    telegramBotToken,
    telegramChatId,
    allowedSlugs
  }
}

export function ensureStorageReady(config: ServiceConfig): void {
  if (config.isProduction && !config.allowEphemeralDb) {
    if (config.dbPath === ':memory:') {
      throw new Error(
        'Refusing to start in production: ":memory:" database is ephemeral. Mount a Railway Volume at /data or set ALLOW_EPHEMERAL_DB=true.'
      )
    }
    const dir = dirname(resolve(config.dbPath))
    let dirStat
    try {
      dirStat = statSync(dir)
    } catch {
      throw new Error(
        `Refusing to start in production: persistent volume directory "${dir}" for COMMENTS_DB_PATH="${config.dbPath}" does not exist. Mount a Railway Volume at ${dir} (or set ALLOW_EPHEMERAL_DB=true to override).`
      )
    }
    if (!dirStat.isDirectory()) {
      throw new Error(
        `Refusing to start in production: "${dir}" is not a directory for COMMENTS_DB_PATH="${config.dbPath}".`
      )
    }
    try {
      accessSync(dir, constants.W_OK)
    } catch {
      throw new Error(
        `Refusing to start in production: persistent volume directory "${dir}" is not writable by current user.`
      )
    }
    return
  }

  if (config.dbPath !== ':memory:') {
    mkdirSync(dirname(resolve(config.dbPath)), { recursive: true })
  }
}

export function isValidSlug(slug: unknown, config: ServiceConfig): slug is string {
  if (typeof slug !== 'string') return false
  if (!SLUG_RE.test(slug)) return false
  if (DISALLOWED_EXACT_SLUGS.has(slug)) return false
  if (config.allowedSlugs && !config.allowedSlugs.has(slug)) return false
  return true
}

export function isOriginAllowed(origin: string | undefined | null, config: ServiceConfig): boolean {
  if (!origin) return false
  const normalized = origin.trim().replace(/\/+$/, '')
  if (config.allowedOrigins.includes(normalized)) {
    return true
  }
  if (!config.isProduction) {
    if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalized)) {
      return true
    }
  }
  return false
}

export function extractTrustedClientIp(headers: {
  xRealIp?: string | null
  xForwardedFor?: string | null
  remoteAddress?: string | null
}): string {
  const realIp = headers.xRealIp?.trim()
  if (realIp) return realIp

  const xff = headers.xForwardedFor
  if (xff) {
    const parts = xff
      .split(',')
      .map(part => part.trim())
      .filter(Boolean)
    if (parts.length > 0) {
      return parts[parts.length - 1]!
    }
  }

  const remote = headers.remoteAddress?.trim()
  if (remote) return remote

  return '127.0.0.1'
}
