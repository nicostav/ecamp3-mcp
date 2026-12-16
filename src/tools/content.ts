import { embeddedMany, linkHref, linkHrefs } from '../client/hal.js'
import type { Checklist, ChecklistItem, ContentNode, MaterialItem } from '../client/types.js'
import { htmlToMarkdown } from '../render/html.js'

export interface RenderedContent {
  markdown: string
  /** Content types that exist in the activity but are not rendered (named once each). */
  notShown: string[]
}

type Data = Record<string, unknown>

const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const records = (value: unknown): Data[] =>
  Array.isArray(value) ? value.filter((v): v is Data => typeof v === 'object' && v !== null) : []

/** The node class from its link: `/api/content_node/single_texts/ab12` is `single_texts`. */
export function kindOf(node: ContentNode): string {
  const parts = (linkHref(node, 'self') ?? '').split('/')
  return parts[parts.length - 2] ?? ''
}

/** Heading for a node: its own name, else its content type (`SafetyConsiderations` → `Safety Considerations`). */
export function labelOf(node: ContentNode): string {
  return (node.instanceName || node.contentTypeName || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
}

const titled = (node: ContentNode, body: string): string =>
  body ? `**${labelOf(node)}**\n${body}` : ''

/** Slots of a layout in display order (`columns` for ColumnLayout, `items` for ResponsiveLayout). */
function slotOrder(data: Data | null): string[] {
  return [...records(data?.columns), ...records(data?.items)].map((s) => str(s.slot))
}

function storyboard(data: Data | null): string {
  const sections = Object.values((data?.sections ?? {}) as Record<string, Data>)
    .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))
    .map((s) => {
      const time = str(s.column1).trim()
      const program = htmlToMarkdown(str(s.column2Html)).replace(/\s*\n+\s*/g, ' ')
      const who = str(s.column3).trim()
      return [time && `**${time}**`, program, who && `(${who})`].filter(Boolean).join(' ')
    })
    .filter(Boolean)
  return sections.length
    ? `**Storyboard** (time, program, responsible)\n${sections.map((l) => `- ${l}`).join('\n')}`
    : ''
}

function multiSelect(data: Data | null): string {
  const options = (data?.options ?? {}) as Record<string, { checked?: boolean }>
  const checked = Object.entries(options)
    .filter(([, option]) => option.checked)
    .map(([key]) => key)
  return checked.join(', ')
}

function material(node: ContentNode, listNames: ReadonlyMap<string, string>): string {
  const lines = embeddedMany<MaterialItem>(node, 'materialItems').map((item) => {
    const amount = [item.quantity, item.unit].filter((v) => v !== null && v !== '').join(' ')
    const list = listNames.get(linkHref(item, 'materialList') ?? '')
    return `- ${[amount, item.article].filter(Boolean).join(' ')}${list ? ` (${list})` : ''}`
  })
  return lines.length ? `**Material**\n${lines.join('\n')}` : ''
}

/** The items ticked in one checklist block, grouped by checklist. */
export interface ChecklistGroup {
  name: string
  items: string[]
}

/**
 * Pure: the ticked items per checklist block (by the block's IRI), grouped by checklist name.
 * `checklists` are the camp's checklists, `items` all their items.
 */
export function checklistsByNode(
  items: readonly ChecklistItem[],
  checklists: readonly Checklist[],
): Map<string, ChecklistGroup[]> {
  const names = new Map(checklists.map((c) => [linkHref(c, 'self') ?? '', c.name]))
  const byNode = new Map<string, Map<string, string[]>>()
  for (const item of [...items].sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))) {
    const name = names.get(linkHref(item, 'checklist') ?? '') ?? ''
    for (const node of linkHrefs(item, 'checklistNodes')) {
      const groups = byNode.get(node) ?? new Map<string, string[]>()
      groups.set(name, [...(groups.get(name) ?? []), item.text.trim()])
      byNode.set(node, groups)
    }
  }
  return new Map(
    [...byNode].map(([node, groups]) => [
      node,
      [...groups].map(([name, list]) => ({ name, items: list.filter(Boolean) })),
    ]),
  )
}

function checklist(node: ContentNode, groups: readonly ChecklistGroup[]): string {
  return groups
    .filter((g) => g.items.length)
    .map(
      (g) =>
        `**${node.instanceName || (g.name ? `Checklist: ${g.name}` : 'Checklist')}**\n${g.items
          .map((i) => `- ${i}`)
          .join('\n')}`,
    )
    .join('\n\n')
}

/**
 * Render an activity's content tree (all nodes of one root) as Markdown. Empty nodes are left
 * out. `listNames` maps a material list IRI to its name. Without `checklists` (ticked items per
 * checklist block) checklist blocks are not rendered and listed in `notShown`.
 */
export function renderContent(
  nodes: readonly ContentNode[],
  listNames: ReadonlyMap<string, string> = new Map(),
  checklists?: ReadonlyMap<string, readonly ChecklistGroup[]>,
): RenderedContent {
  const children = new Map<string, ContentNode[]>()
  let root: ContentNode | undefined
  for (const node of nodes) {
    const parent = linkHref(node, 'parent')
    if (!parent) root = node
    else children.set(parent, [...(children.get(parent) ?? []), node])
  }
  const notShown = new Set<string>()

  const render = (node: ContentNode): string => {
    switch (kindOf(node)) {
      case 'column_layouts':
      case 'responsive_layouts': {
        const order = slotOrder(node.data)
        const rank = (slot: string | null) => {
          const i = order.indexOf(slot ?? '')
          return i === -1 ? order.length : i
        }
        return (children.get(linkHref(node, 'self') ?? '') ?? [])
          .sort((a, b) => rank(a.slot) - rank(b.slot) || a.position - b.position)
          .map(render)
          .filter(Boolean)
          .join('\n\n')
      }
      case 'single_texts':
        return titled(node, htmlToMarkdown(str(node.data?.html)))
      case 'storyboards':
        return storyboard(node.data)
      case 'multi_selects':
        return titled(node, multiSelect(node.data))
      case 'material_nodes':
        return material(node, listNames)
      case 'checklist_nodes':
        if (!checklists) {
          notShown.add(labelOf(node))
          return ''
        }
        return checklist(node, checklists.get(linkHref(node, 'self') ?? '') ?? [])
      case 'no_datas':
        return ''
      default:
        notShown.add(labelOf(node) || kindOf(node))
        return ''
    }
  }

  return { markdown: root ? render(root) : '', notShown: [...notShown].sort() }
}
