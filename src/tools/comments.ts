import { iriId, linkHref } from '../client/hal.js'
import type { Comment } from '../client/types.js'
import { htmlToMarkdown } from '../render/html.js'

export interface CommentView {
  author: string
  /** `YYYY-MM-DD HH:mm`, as eCamp returns it. */
  date: string
  text: string
  resolved?: true
  replies?: CommentView[]
}

const clock = (iso: string): string => iso.slice(0, 16).replace('T', ' ')

/**
 * Pure: the comments of one activity as threads, oldest first. `names` maps a camp collaboration
 * ID to a display name; the author's own display name is used when the collaboration is gone.
 */
export function buildComments(
  comments: readonly Comment[],
  names: ReadonlyMap<string, string>,
): CommentView[] {
  const view = (c: Comment): CommentView => ({
    author:
      names.get(iriId(linkHref(c, 'author') ?? '')) || c.authorDisplayName || '(unknown author)',
    date: clock(c.createTime),
    text: htmlToMarkdown(c.textHtml ?? ''),
    ...(c.resolvedAt ? { resolved: true as const } : {}),
  })
  const byTime = (a: Comment, b: Comment): number => a.createTime.localeCompare(b.createTime)
  const repliesOf = new Map<string, Comment[]>()
  for (const c of comments) {
    const parent = linkHref(c, 'parent')
    if (parent) repliesOf.set(parent, [...(repliesOf.get(parent) ?? []), c])
  }
  return comments
    .filter((c) => !linkHref(c, 'parent'))
    .sort(byTime)
    .map((c) => {
      const replies = (repliesOf.get(linkHref(c, 'self') ?? '') ?? []).sort(byTime).map(view)
      return { ...view(c), ...(replies.length ? { replies } : {}) }
    })
}
