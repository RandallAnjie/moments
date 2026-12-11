// Server-side session revocation on top of the stateless JWT.
//
// A token stays valid until its exp unless:
//   - it was issued before SESSIONS_VALID_AFTER (every session from before the
//     2026-12-11 penetration test: the testers held an admin token),
//   - it was issued before its user's `auth:validAfter:<id>` (set when the
//     password changes or the user signs out everywhere), or
//   - it was signed out itself (`auth:revoked:<sha256>` until its exp).
import type { H3Event } from 'h3'
import { getCfEnv } from '~/lib/cf-env'
import type { JwtPayload } from '~/lib/auth/jwt'

/** Unix seconds: tokens issued before this are refused. */
export const SESSIONS_VALID_AFTER = 1796958127 // 2026-12-11T03:02:07Z: every session from before the fixes

function kvOf(event: H3Event): KVNamespace | null {
  return (getCfEnv(event).KV as KVNamespace | undefined) ?? null
}

async function tokenKey(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function sessionRevoked(event: H3Event, token: string, payload: JwtPayload): Promise<boolean> {
  const iat = typeof payload.iat === 'number' ? payload.iat : 0
  if (iat < SESSIONS_VALID_AFTER) return true
  const kv = kvOf(event)
  if (!kv) return false
  const [validAfter, revoked] = await Promise.all([
    kv.get(`auth:validAfter:${payload.userId}`),
    kv.get(`auth:revoked:${await tokenKey(token)}`),
  ])
  if (revoked) return true
  return validAfter !== null && iat < (parseInt(validAfter, 10) || 0)
}

/** Sign one token out for good (until it would have expired anyway). */
export async function revokeToken(event: H3Event, token: string, payload: JwtPayload | null): Promise<void> {
  const kv = kvOf(event)
  if (!kv) return
  const now = Math.floor(Date.now() / 1000)
  const ttl = Math.max(60, (payload?.exp ?? now + 7 * 86400) - now)
  await kv.put(`auth:revoked:${await tokenKey(token)}`, '1', { expirationTtl: ttl })
}

/** Every token of this user issued until now stops working. */
export async function revokeUserSessions(event: H3Event, userId: number): Promise<void> {
  const kv = kvOf(event)
  if (!kv) return
  // A token signed in this same second would share the iat: count from the next one.
  await kv.put(`auth:validAfter:${userId}`, String(Math.floor(Date.now() / 1000) + 1), { expirationTtl: 60 * 86400 })
}
