// Signing out revokes the token itself (lib/auth/session.ts), not only the cookie.
import { verifyToken, type JwtPayload } from '~/lib/auth/jwt'
import { revokeToken } from '~/lib/auth/session'

export default defineEventHandler(async (event) => {
  const token = getCookie(event, 'token')
  if (token) {
    const payload = await verifyToken<JwtPayload>(event, token)
    if (payload) await revokeToken(event, token, payload)
  }
  setCookie(event, 'token', '', { httpOnly: true, secure: true, sameSite: 'lax', maxAge: 0, path: '/' })
  setCookie(event, 'userId', '', { secure: true, sameSite: 'lax', maxAge: 0, path: '/' })
  return { success: true }
})
