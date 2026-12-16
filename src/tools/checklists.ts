import { linkHref } from '../client/hal.js'
import type { Checklist, ChecklistItem, ContentNode } from '../client/types.js'
import { checklistsByNode, type ChecklistGroup } from './content.js'
import type { ToolContext } from './result.js'

/**
 * The ticked checklist items per checklist block of a camp. Only requests anything (2 requests)
 * when one of the nodes is a checklist block.
 */
export async function loadChecklistGroups(
  ctx: ToolContext,
  campIri: string,
  nodes: readonly ContentNode[],
): Promise<Map<string, ChecklistGroup[]>> {
  const hasChecklist = nodes.some((n) => (linkHref(n, 'self') ?? '').includes('/checklist_nodes/'))
  if (!hasChecklist) return new Map()
  const [items, checklists] = await Promise.all([
    ctx.hal.getCollection<ChecklistItem>('/checklist_items', { 'checklist.camp': campIri }),
    ctx.hal.getCollection<Checklist>('/checklists', { camp: campIri }),
  ])
  return checklistsByNode(items.items, checklists.items)
}
