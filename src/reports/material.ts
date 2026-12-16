import { linkHref } from '../client/hal.js'
import type { MaterialItem } from '../client/types.js'

export interface MaterialRow {
  article: string
  unit?: string
  /** Sum of the known quantities; absent when no entry has one. */
  quantity?: number
  /** Number of entries that have no quantity. */
  withoutQuantity?: number
  entries: number
  lists: string[]
  activities: string[]
}

export interface MaterialSummary {
  rows: MaterialRow[]
  entries: number
}

const norm = (value: string | null | undefined): string => (value ?? '').trim().toLowerCase()
const unique = (values: string[]): string[] =>
  [...new Set(values)].sort((a, b) => a.localeCompare(b))

/**
 * Pure: material entries summed per article and unit (case-insensitive). Entries with different
 * units are kept apart. `listNames` maps a material list IRI to its name, `activityByNode` a
 * material node IRI to the title of its activity. `list` keeps only entries of that list.
 */
export function materialSummary(
  items: readonly MaterialItem[],
  listNames: ReadonlyMap<string, string>,
  activityByNode: ReadonlyMap<string, string>,
  list?: string,
): MaterialSummary {
  const wantedList = norm(list)
  const rows = new Map<string, MaterialRow & { lists: string[]; activities: string[] }>()
  let entries = 0

  for (const item of items) {
    const article = (item.article ?? '').trim()
    if (!article) continue
    const listName = listNames.get(linkHref(item, 'materialList') ?? '') ?? ''
    if (wantedList && norm(listName) !== wantedList) continue
    entries++

    const key = `${norm(article)}\u0000${norm(item.unit)}`
    const row = rows.get(key) ?? {
      article,
      ...(item.unit?.trim() ? { unit: item.unit.trim() } : {}),
      entries: 0,
      lists: [],
      activities: [],
    }
    row.entries++
    if (item.quantity === null || item.quantity === undefined) {
      row.withoutQuantity = (row.withoutQuantity ?? 0) + 1
    } else {
      row.quantity = Math.round(((row.quantity ?? 0) + item.quantity) * 1000) / 1000
    }
    if (listName) row.lists.push(listName)
    const activity = activityByNode.get(linkHref(item, 'materialNode') ?? '')
    if (activity) row.activities.push(activity)
    rows.set(key, row)
  }

  return {
    entries,
    rows: [...rows.values()]
      .map((r) => ({ ...r, lists: unique(r.lists), activities: unique(r.activities) }))
      .sort(
        (a, b) => a.article.localeCompare(b.article) || (a.unit ?? '').localeCompare(b.unit ?? ''),
      ),
  }
}
