import { asc, eq } from 'drizzle-orm'
import { useDb } from '~/lib/db/d1'
import { comments, memos } from '~/lib/db/schema'
import { publicComment } from '~/lib/security'

type GetCommentReq = {
  memoId: number
}

export default defineEventHandler(async (event) => {
  const { memoId } = ((await readBody(event)) ?? {}) as GetCommentReq
  const id = typeof memoId === 'number' ? memoId : parseInt(String(memoId), 10)
  if (!Number.isFinite(id)) return { success: false, message: 'memoId 不能为空' }
  const db = useDb(event)
  // A private memo's comments are as private as the memo (memo/detail's rule).
  const memo = (await db.select({ availableForProple: memos.availableForProple }).from(memos).where(eq(memos.id, id)).limit(1))[0]
  if (!memo) return { success: true, data: [] }
  if (memo.availableForProple && memo.availableForProple !== '') {
    const info = memo.availableForProple.split(',')
    if (!info.includes('#' + event.context.userId + '$')) {
      return { success: false, message: '401 Unauthorized 未授权查看该内容，请登陆或者联系作者获取权限' }
    }
  }
  const data = await db
    .select()
    .from(comments)
    .where(eq(comments.memoId, id))
    .orderBy(asc(comments.createdAt))
    .limit(10)
  return {
    success: true,
    data: data.map(publicComment),
  }
})
