// Cloudflare-native user-settings save:
//   - prisma -> D1 (drizzle) via useDb(event)
//   - bcrypt -> Web Crypto PBKDF2 via hashPassword()
//   - redis -> KV binding (key `changeEmail${newEMail}` matches sendMail.post.ts)
import { and, eq, ne } from 'drizzle-orm'
import { hashPassword, verifyPassword } from '~/lib/auth/password'
import { revokeUserSessions } from '~/lib/auth/session'
import { sanitizeUserCss } from '~/lib/security'
import { useDb } from '~/lib/db/d1'
import { users } from '~/lib/db/schema'
import { getCfEnv } from '~/lib/cf-env'

type SaveSettingsReq = {
  username?: string
  eMail?: string
  newEMail?: string
  password?: string
  nickname?: string
  slogan?: string
  avatarUrl?: string
  coverUrl?: string
  css?: string
  js?: string
  eMailVerificationCode?: string
  oldPassword?: string
}

function getKv(event: any): KVNamespace {
  const kv = getCfEnv(event).KV
  if (!kv) {
    throw new Error(
      'KV binding "KV" is not available on event.context.cloudflare.env or globalThis.__CF_ENV__.',
    )
  }
  return kv
}

export default defineEventHandler(async (event) => {
  // Only these fields are taken. `eMail` used to pass through `...rest`
  // straight into the row, which changed the address without its code; a
  // new address goes through `newEMail` and the code sent to it.
  const body = ((await readBody(event)) ?? {}) as Record<string, unknown>
  const text = (key: string): string | undefined => (typeof body[key] === 'string' ? (body[key] as string) : undefined)
  const username = text('username')
  const password = text('password')
  const oldPassword = text('oldPassword')
  const nickname = text('nickname')
  const avatarUrl = text('avatarUrl')
  const slogan = text('slogan')
  const coverUrl = text('coverUrl')
  const newEMail = text('newEMail')
  const eMailVerificationCode = text('eMailVerificationCode')
  const css = body.css === undefined ? undefined : sanitizeUserCss(body.css)

  const userId = event.context.userId
  if (!userId) {
    return { success: false, message: '未登录' }
  }

  const db = useDb(event)

  const updated: SaveSettingsReq = {}
  if (password) {
    // A new password needs the current one: a stolen session alone cannot
    // lock its owner out.
    const current = await db.select({ password: users.password }).from(users).where(eq(users.id, userId)).limit(1)
    const check = current[0] && oldPassword ? await verifyPassword(oldPassword, current[0].password) : { valid: false }
    if (!check.valid) {
      return { success: false, message: '当前密码不正确' }
    }
    if (password.length < 8 || password.length > 200) {
      return { success: false, message: '新密码长度需在 8 到 200 个字符之间' }
    }
    updated.password = await hashPassword(password)
  }
  updated.nickname = (nickname || '无名侠士').slice(0, 100)
  updated.avatarUrl = (avatarUrl || '/avatar.webp').slice(0, 1000)
  updated.slogan = (slogan || '星垂平野阔，月涌大江流。').slice(0, 500)
  updated.coverUrl = (coverUrl || '/cover.webp').slice(0, 1000)

  const data: SaveSettingsReq = { ...updated, ...(css !== undefined ? { css } : {}) }

  if (username) {
    const userExist = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.username, username), ne(users.id, userId)))
      .limit(1)
    if (userExist[0]) {
      return { success: false, message: '用户名已存在' }
    }
    data.username = username
  }

  let mailChange = false
  if (newEMail) {
    mailChange = true
    const exitUserRows = await db
      .select({ id: users.id, eMail: users.eMail })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
    const exitUser = exitUserRows[0]
    if (!exitUser) {
      return { success: false, message: '用户不存在' }
    }
    if (exitUser.eMail === newEMail) {
      return { success: false, message: '新邮箱与旧邮箱相同' }
    }
    const exitMailRows = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.eMail, newEMail))
      .limit(1)
    if (exitMailRows[0]) {
      return { success: false, message: '邮箱已存在' }
    }
  }

  if (mailChange) {
    if (!eMailVerificationCode) {
      return { success: false, message: '请输入验证码' }
    }
    const kv = getKv(event)
    const codeKey = 'changeEmail' + newEMail
    const verificationCode = await kv.get(codeKey)
    if (!verificationCode || verificationCode !== eMailVerificationCode) {
      return { success: false, message: '验证码错误' }
    }
    await kv.delete(codeKey)
    data.eMail = newEMail
  }

  // Build the update payload preserving prisma's "undefined = skip" semantic:
  // nickname/avatarUrl/slogan/coverUrl always have legacy defaults applied above,
  // so they are always written; css/username/password/eMail are written only
  // when the caller actually supplied them (or when mailChange set eMail).
  const setPayload: Record<string, unknown> = {
    nickname: data.nickname,
    avatarUrl: data.avatarUrl,
    slogan: data.slogan,
    coverUrl: data.coverUrl,
    updatedAt: new Date().toISOString(),
  }
  if (data.username !== undefined) setPayload.username = data.username
  if (data.password !== undefined) setPayload.password = data.password
  if (data.eMail !== undefined) setPayload.eMail = data.eMail
  if (data.css !== undefined) setPayload.css = data.css

  await db.update(users).set(setPayload).where(eq(users.id, userId))
  if (data.password !== undefined) {
    // Every session of this account, this one included, signs in again.
    await revokeUserSessions(event, userId)
  }

  return { success: true }
})
