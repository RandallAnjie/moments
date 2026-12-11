// Cloudflare-native login: D1 (drizzle) + Web Crypto PBKDF2 + Workers JWT.
// Legacy bcrypt hashes still verify and are transparently upgraded to PBKDF2
// on first successful login (see verifyPassword → needsRehash).
import { eq, or } from 'drizzle-orm'
import { signToken, getJwtExpiresInSeconds } from '~/lib/auth/jwt'
import { hashPassword, verifyPassword } from '~/lib/auth/password'
import { useDb } from '~/lib/db/d1'
import { users } from '~/lib/db/schema'
import { getCfEnv } from '~/lib/cf-env'
import { clientIp, withinRateLimit } from '~/lib/security'

type loginReq = {
  username: string
  password: string
}

export type JwtPayload = {
  username: string
  exp: number
  userId: number
}

export default defineEventHandler(async (event) => {
  const { username, password } = (await readBody(event)) as loginReq
  let token = ''
  if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
    return {
      success: false,
      message: '用户名（邮箱）或密码不能为空',
      token,
    }
  }

  // Guessing passwords: a few tries per address and per account.
  const kv = getCfEnv(event).KV as KVNamespace | undefined
  if (kv) {
    const ip = clientIp(event)
    const ok = await withinRateLimit(kv, `login:ip:${ip}`, 30, 900)
      && await withinRateLimit(kv, `login:user:${username.toLowerCase().slice(0, 200)}`, 10, 900)
    if (!ok) {
      return { success: false, message: '尝试次数过多，请十五分钟后再试', token }
    }
  }

  const db = useDb(event)
  const rows = await db
    .select()
    .from(users)
    .where(or(eq(users.username, username), eq(users.eMail, username)))
    .limit(1)
  const user = rows[0]

  if (!user) {
    return {
      message: '用户名（邮箱）或密码错误',
      success: false,
      token,
    }
  }

  const result = await verifyPassword(password, user.password)
  if (!result.valid) {
    return {
      message: '用户名（邮箱）或密码错误',
      success: false,
      token,
    }
  }

  if (result.needsRehash) {
    const newHash = await hashPassword(password)
    await db.update(users).set({ password: newHash }).where(eq(users.id, user.id))
  }

  token = await signToken(event, {
    username: user.username,
    userId: user.id,
  })

  const ttlSeconds = getJwtExpiresInSeconds(event)
  const cookieExpires = new Date(Date.now() + ttlSeconds * 1000)
  // The session is HttpOnly: no script on the page can read it. `userId`
  // only tells the pages that someone is signed in.
  setCookie(event, 'token', token, { expires: cookieExpires, httpOnly: true, secure: true, sameSite: 'lax', path: '/' })
  setCookie(event, 'userId', '' + user.id, { expires: cookieExpires, secure: true, sameSite: 'lax', path: '/' })

  return {
    success: true,
    userinfo: {
      username: user.username,
      userId: user.id,
      nickname: user.nickname,
      avatarUrl: user.avatarUrl,
      slogan: user.slogan,
      coverUrl: user.coverUrl,
      favicon: user.favicon,
      title: user.title,
      css: user.css,
      js: user.js,
    },
    message: '',
  }
})
