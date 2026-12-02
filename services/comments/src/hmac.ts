import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'

export type ModAction = 'approve' | 'delete' | 'block' | 'reply' | 'pause'

export interface SignedModParams {
  action: ModAction
  id?: string
  slug?: string
  exp: number
}

export interface FormTokenClaims {
  jti: string
  slug: string
  ipHash: string
  issuedAtMs: number
  powBits: number
}

export interface ModerationLinks {
  approveUrl: string
  deleteUrl: string
  blockUrl: string
  replyUrl: string
}

const VALID_ACTIONS = new Set<string>(['approve', 'delete', 'block', 'reply', 'pause'])
export const MOD_LINK_TTL_SECONDS = 7 * 24 * 60 * 60
export const FORM_TOKEN_MIN_DWELL_MS = 3_000
export const FORM_TOKEN_MAX_TTL_MS = 2 * 60 * 60 * 1_000

export function hashClientIp(ip: string, secret: string): string {
  return createHmac('sha256', secret).update(`ip:v1:${ip.trim()}`).digest('hex')
}

export function issueFormToken(
  input: {
    slug: string
    ipHash: string
    issuedAtMs: number
    powBits: number
    jti?: string
  },
  secret: string
): string {
  const claims: FormTokenClaims = {
    jti: input.jti || randomUUID(),
    slug: input.slug,
    ipHash: input.ipHash,
    issuedAtMs: input.issuedAtMs,
    powBits: input.powBits
  }
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf-8').toString('base64url')
  const sig = createHmac('sha256', secret).update(`form:v1:${payloadB64}`).digest('hex')
  return `${payloadB64}.${sig}`
}

export function verifyFormToken(
  rawToken: unknown,
  expected: { slug: string; ipHash: string; nowMs: number },
  secret: string
):
  | { ok: true; claims: FormTokenClaims; expiresAtMs: number }
  | { ok: false; reason: string } {
  if (typeof rawToken !== 'string' || rawToken.length < 20 || rawToken.length > 2048) {
    return { ok: false, reason: 'Missing or invalid form token.' }
  }
  const dotIdx = rawToken.indexOf('.')
  if (dotIdx <= 0 || rawToken.indexOf('.', dotIdx + 1) !== -1) {
    return { ok: false, reason: 'Malformed form token.' }
  }

  const payloadB64 = rawToken.slice(0, dotIdx)
  const sigHex = rawToken.slice(dotIdx + 1).toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(sigHex)) {
    return { ok: false, reason: 'Malformed form token signature.' }
  }

  const expectedSigHex = createHmac('sha256', secret)
    .update(`form:v1:${payloadB64}`)
    .digest('hex')
  const providedBuf = Buffer.from(sigHex, 'hex')
  const expectedBuf = Buffer.from(expectedSigHex, 'hex')
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, reason: 'Invalid form token signature.' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'))
  } catch {
    return { ok: false, reason: 'Corrupted form token payload.' }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'Invalid form token payload.' }
  }
  const obj = parsed as Record<string, unknown>
  if (
    typeof obj.jti !== 'string' ||
    obj.jti.length < 8 ||
    obj.jti.length > 128 ||
    typeof obj.slug !== 'string' ||
    typeof obj.ipHash !== 'string' ||
    typeof obj.issuedAtMs !== 'number' ||
    !Number.isFinite(obj.issuedAtMs) ||
    typeof obj.powBits !== 'number' ||
    !Number.isInteger(obj.powBits) ||
    obj.powBits < 0 ||
    obj.powBits > 28
  ) {
    return { ok: false, reason: 'Malformed form token claims.' }
  }

  if (obj.slug !== expected.slug) {
    return { ok: false, reason: 'Form token does not match this page.' }
  }
  if (!safeCompareToken(obj.ipHash, expected.ipHash)) {
    return { ok: false, reason: 'Form token does not match client session.' }
  }

  const elapsedMs = expected.nowMs - obj.issuedAtMs
  if (elapsedMs < FORM_TOKEN_MIN_DWELL_MS) {
    return {
      ok: false,
      reason: 'Submitted too quickly — wait a moment and try again.'
    }
  }
  if (elapsedMs > FORM_TOKEN_MAX_TTL_MS) {
    return {
      ok: false,
      reason: 'Form session expired — please reload the page and try again.'
    }
  }

  const claims: FormTokenClaims = {
    jti: obj.jti,
    slug: obj.slug,
    ipHash: obj.ipHash,
    issuedAtMs: obj.issuedAtMs,
    powBits: obj.powBits
  }

  return {
    ok: true,
    claims,
    expiresAtMs: claims.issuedAtMs + FORM_TOKEN_MAX_TTL_MS
  }
}

export function countLeadingZeroBits(digest: Uint8Array): number {
  let bits = 0
  for (let i = 0; i < digest.length; i++) {
    const byte = digest[i]!
    if (byte === 0) {
      bits += 8
    } else {
      bits += Math.clz32(byte) - 24
      break
    }
  }
  return bits
}

export function verifyPowSolution(
  formToken: string,
  powNonce: unknown,
  powBits: number
): boolean {
  if (powBits <= 0) return true
  if (typeof powNonce !== 'string' || powNonce.length < 1 || powNonce.length > 64) {
    return false
  }
  const digest = createHash('sha256')
    .update(`${formToken}:${powNonce}`, 'utf-8')
    .digest()
  return countLeadingZeroBits(digest) >= powBits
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

export function buildCommentModerationLinks(
  serviceBaseUrl: string,
  commentId: string,
  slug: string,
  secret: string,
  nowMs: number = Date.now(),
  exp?: number
): ModerationLinks {
  return {
    approveUrl: buildSignedModUrl(
      serviceBaseUrl,
      { action: 'approve', id: commentId, slug, exp },
      secret,
      nowMs
    ),
    deleteUrl: buildSignedModUrl(
      serviceBaseUrl,
      { action: 'delete', id: commentId, slug, exp },
      secret,
      nowMs
    ),
    blockUrl: buildSignedModUrl(
      serviceBaseUrl,
      { action: 'block', id: commentId, slug, exp },
      secret,
      nowMs
    ),
    replyUrl: buildSignedModUrl(
      serviceBaseUrl,
      { action: 'reply', id: commentId, slug, exp },
      secret,
      nowMs
    )
  }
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

  if ((action === 'approve' || action === 'delete' || action === 'block') && !params.id) {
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
