// Cookie-based auth middleware backed by the Workers JWT utility.
//
// Security fixes of 2026-12-11 (penetration test):
//   - paths are compared normalized: `/api/files/upload/` used to skip the
//     login check while Nitro routed it to the same handler;
//   - a state-changing API call from another origin is refused: a page on any
//     *.randallanjie.com host is same-site, so SameSite=Lax cookies went along
//     and a sibling subdomain could change a signed-in member's password;
//   - tokens can be revoked (lib/auth/session.ts).
import type { H3Event } from 'h3'
import { verifyToken, type JwtPayload } from '~/lib/auth/jwt'
import { sessionRevoked } from '~/lib/auth/session'
import { normalizeApiPath } from '~/lib/security'

const needLoginUrl = new Set([
  '/api/memo/save',
  '/api/files/upload',
  '/api/memo/remove',
  '/api/memo/pinned',
  '/api/memo/readexternal',
  '/api/comment/remove',
  '/api/user/list',
  '/api/user/settings/save',
  '/api/user/settings/full',
  '/api/sendemail',
  '/api/push/subscribe',
  '/api/push/unsubscribe',
  '/api/push/test',
])

const needAdminUrl = new Set([
  '/api/site/config/save',
])

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** The host a browser says sent the request; null when it names none. */
function senderHost(value: string | undefined): string | null {
  if (!value) return null
  if (value === 'null') return 'null'
  try {
    return new URL(value).host.toLowerCase()
  } catch {
    return 'invalid'
  }
}

function clearSession(event: H3Event) {
  setCookie(event, 'token', '', { httpOnly: true, secure: true, sameSite: 'lax', maxAge: 0, path: '/' })
  setCookie(event, 'userId', '', { secure: true, sameSite: 'lax', maxAge: 0, path: '/' })
}

export default defineEventHandler(async (event) => {
  const url = getRequestURL(event)
  const path = normalizeApiPath(url.pathname)

  if (path.startsWith('/api/') && !SAFE_METHODS.has(event.method)) {
    // Browsers name the page that sent a request; one from another origin is
    // refused. Clients that are not browsers send neither header.
    const from = senderHost(getRequestHeader(event, 'origin')) ?? senderHost(getRequestHeader(event, 'referer'))
    const own = new Set(
      [getRequestHeader(event, 'host'), getRequestHeader(event, 'x-forwarded-host'), url.host]
        .filter((h): h is string => Boolean(h))
        .map((h) => h.split(',')[0].trim().toLowerCase()),
    )
    if (from !== null && !own.has(from)) {
      throw createError({ statusCode: 403, statusMessage: 'Cross-origin request refused' })
    }
  }

  const cookieToken = getCookie(event, 'token')
  let payload = cookieToken
    ? await verifyToken<JwtPayload>(event, cookieToken)
    : null
  if (payload && cookieToken && await sessionRevoked(event, cookieToken, payload)) {
    payload = null
  }

  if (cookieToken && !payload) {
    clearSession(event)
  }

  if (payload && (path === '/login' || path === '/register')) {
    await sendRedirect(event, '/', 302)
    return
  }

  if (needAdminUrl.has(path)) {
    if (!payload || payload.userId !== 1) {
      throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
    }
  }

  if (needLoginUrl.has(path) && !payload) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }

  if (payload) {
    event.context.userId = payload.userId
    event.context.token = cookieToken
  }
})
