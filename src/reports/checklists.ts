import { linkHref, linkHrefs } from '../client/hal.js'
import type { Checklist, ChecklistItem, ContentNode } from '../client/types.js'
import type { ActivityInfo } from '../tools/activities.js'

export interface CoveredItem {
  item: string
  activities: { title: string; start?: string }[]
}

export interface ChecklistCoverage {
  checklist: string
  covered: CoveredItem[]
  /** Items that no activity ticks. */
  notCovered: string[]
}

/**
 * Pure: for each checklist of a camp, which activities tick which items, and which items nobody
 * ticks. Items of sub-levels are named with their parents ("Parent > Item"). Items that only
 * group others (have children) are left out when their children exist.
 */
export function checklistCoverage(
  checklists: readonly Checklist[],
  items: readonly ChecklistItem[],
  nodes: readonly ContentNode[],
  activities: readonly ActivityInfo[],
  only?: string,
): ChecklistCoverage[] {
  const byRoot = new Map(activities.flatMap((a) => (a.root ? [[a.root, a] as const] : [])))
  const rootOfNode = new Map(
    nodes.map((n) => [linkHref(n, 'self') ?? '', linkHref(n, 'root') ?? linkHref(n, 'self')]),
  )
  const byIri = new Map(items.map((i) => [linkHref(i, 'self') ?? '', i]))
  const pathOf = (item: ChecklistItem): string => {
    const parent = byIri.get(linkHref(item, 'parent') ?? '')
    return `${parent ? `${pathOf(parent)} > ` : ''}${item.text.trim()}`
  }
  const wanted = only?.trim().toLowerCase()

  return [...checklists]
    .filter((c) => !wanted || c.name.toLowerCase().includes(wanted))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((list) => {
      const own = items
        .filter((i) => linkHref(i, 'checklist') === linkHref(list, 'self'))
        .filter((i) => !(i._links?.children as unknown[] | undefined)?.length)
        .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))
      const covered: CoveredItem[] = []
      const notCovered: string[] = []
      for (const item of own) {
        const seen = new Map<string, ActivityInfo>()
        for (const node of linkHrefs(item, 'checklistNodes')) {
          const activity = byRoot.get(rootOfNode.get(node) ?? '')
          if (activity) seen.set(activity.iri ?? activity.title, activity)
        }
        if (!seen.size) notCovered.push(pathOf(item))
        else
          covered.push({
            item: pathOf(item),
            activities: [...seen.values()].map((a) => ({
              title: a.title,
              ...(a.schedule[0] ? { start: a.schedule[0].start } : {}),
            })),
          })
      }
      return { checklist: list.name, covered, notCovered }
    })
}
