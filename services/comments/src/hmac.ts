import { createHmac, timingSafeEqual } from 'node:crypto'

export type ModAction = 'delete' | 'block' | 'reply' | 'pause'

export interface SignedModParams {
  action: ModAction
  id?: string
  slug?: string
  exp: number
}

const VALID_ACTIONS = new Set<string>(['delete', 'block', 'reply', 'pause'])
export const MOD_LINK_TTL_SECONDS = 7 * 24 * 60 * 60

export function hashClientIp(ip: string, secret: string): string {
  return createHmac('sha256', secret).update(`ip:v1:${ip.trim()}`).digest('hex')
}

function buildCanonicalModString(params: SignedModParams): string {
  return [
    'mod:v1',
    params.action,
    params.id || '',
    params.slug || '',
    String(params.exp)
  ].join(':')
}

export function signModParams(params: SignedModParams, secret: string): string {
  return createHmac('sha256', secret)
    .update(buildCanonicalModString(params))
    .digest('hex')
}

export function buildSignedModUrl(
  baseUrl: string,
  params: Omit<SignedModParams, 'exp'> & { exp?: number },
  secret: string,
  nowMs: number = Date.now()
): string {
  const exp = params.exp ?? Math.floor(nowMs / 1000) + MOD_LINK_TTL_SECONDS
  const fullParams: SignedModParams = {
    action: params.action,
    id: params.id || '',
    slug: params.slug || '',
    exp
  }
  const sig = signModParams(fullParams, secret)
  const search = new URLSearchParams()
  search.set('action', fullParams.action)
  if (fullParams.id) search.set('id', fullParams.id)
  if (fullParams.slug) search.set('slug', fullParams.slug)
  search.set('exp', String(exp))
  search.set('sig', sig)
  return `${baseUrl.replace(/\/+$/, '')}/mod?${search.toString()}`
}

export function verifyModParams(
  raw: {
    action?: string | null
    id?: string | null
    slug?: string | null
    exp?: string | number | null
    sig?: string | null
  },
  secret: string,
  nowMs: number = Date.now()
): { ok: true; params: SignedModParams } | { ok: false; reason: string } {
  const action = (raw.action || '').trim()
  if (!VALID_ACTIONS.has(action)) {
    return { ok: false, reason: 'Invalid moderation action.' }
  }

  const expNum = typeof raw.exp === 'number' ? raw.exp : Number(raw.exp)
  if (!Number.isInteger(expNum) || expNum <= 0) {
    return { ok: false, reason: 'Invalid expiration timestamp.' }
  }

  const nowSec = Math.floor(nowMs / 1000)
  if (expNum <= nowSec) {
    return { ok: false, reason: 'This moderation link has expired.' }
  }

  const sigHex = (raw.sig || '').trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(sigHex)) {
    return { ok: false, reason: 'Malformed signature.' }
  }

  const params: SignedModParams = {
    action: action as ModAction,
    id: (raw.id || '').trim(),
    slug: (raw.slug || '').trim(),
    exp: expNum
  }

  const expectedHex = signModParams(params, secret)
  const providedBuf = Buffer.from(sigHex, 'hex')
  const expectedBuf = Buffer.from(expectedHex, 'hex')
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, reason: 'Invalid moderation signature.' }
  }

  if ((action === 'delete' || action === 'block') && !params.id) {
    return { ok: false, reason: 'Missing target comment ID.' }
  }
  if (action === 'reply' && !params.slug && !params.id) {
    return { ok: false, reason: 'Reply action requires a target slug or comment ID.' }
  }

  return { ok: true, params }
}

export function safeCompareToken(provided: string | undefined | null, expected: string): boolean {
  if (!provided || !expected) return false
  const a = createHmac('sha256', 'token-compare').update(provided).digest()
  const b = createHmac('sha256', 'token-compare').update(expected).digest()
  return timingSafeEqual(a, b)
}
