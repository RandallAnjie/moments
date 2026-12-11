import { eq, sql } from 'drizzle-orm'
import { useDb } from '~/lib/db/d1'
import { memos } from '~/lib/db/schema'
import { getCfEnv } from '~/lib/cf-env'
import { clientIp } from '~/lib/security'

type LikeMemoReq = {
  memoId?: number
  like: boolean
}

export default defineEventHandler(async (event) => {
  const { memoId, like } = ((await readBody(event)) ?? {}) as LikeMemoReq
  const id = typeof memoId === 'number' ? memoId : parseInt(String(memoId), 10)
  if (!Number.isFinite(id)) {
    return { success: false, message: 'memoId 不能为空' }
  }
  const db = useDb(event)
  // Likes are open to visitors, but one per visitor: a like is remembered
  // for the signed-in member (or the address), an unlike only takes back
  // one's own. Anyone could move any count either way (2026-12-11).
  const kv = getCfEnv(event).KV as KVNamespace | undefined
  if (kv) {
    const who = event.context.userId ? `u${event.context.userId}` : `ip${clientIp(event)}`
    const key = `like:${id}:${who}`
    const liked = await kv.get(key)
    if ((like && liked) || (!like && !liked)) {
      const current = await db.select({ favCount: memos.favCount }).from(memos).where(eq(memos.id, id)).limit(1)
      return { success: true, data: current[0] ?? null }
    }
    if (like) await kv.put(key, '1', { expirationTtl: 365 * 86400 })
    else await kv.delete(key)
  }
  const delta = like ? 1 : -1
  const updated = await db
    .update(memos)
    .set({
      favCount: sql`max(0, ${memos.favCount} + ${delta})`,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(memos.id, id))
    .returning({ favCount: memos.favCount })

  const data = updated[0] ?? null
  return {
    success: true,
    data,
  }
})
