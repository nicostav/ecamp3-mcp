import { describe, expect, it } from 'vitest'
import { checklistsByNode, renderContent } from '../../src/tools/content.js'
import type { Checklist, ChecklistItem, ContentNode } from '../../src/client/types.js'

let counter = 0
const selfOf = (n: ContentNode): string => (n._links!.self as { href: string }).href

function node(
  kind: string,
  typeName: string,
  parent: ContentNode | null,
  extra: Record<string, unknown> = {},
): ContentNode {
  const id = `n${++counter}`
  return {
    id,
    contentTypeName: typeName,
    slot: null,
    position: 0,
    instanceName: null,
    data: null,
    _links: {
      self: { href: `/api/content_node/${kind}/${id}` },
      ...(parent ? { parent: { href: selfOf(parent) } } : {}),
    },
    ...extra,
  } as ContentNode
}

const columnRoot = () => node('column_layouts', 'ColumnLayout', null, { data: { columns: [] } })

describe('renderContent', () => {
  it('renders texts in slot order, then position, with their type as heading', () => {
    const root = columnRoot()
    const layout = node('responsive_layouts', 'ResponsiveLayout', root, {
      data: { items: [{ slot: 'main' }, { slot: 'aside-top' }] },
    })
    const aside = node('single_texts', 'SafetyConsiderations', layout, {
      slot: 'aside-top',
      data: { html: '<p>Wear helmets</p>' },
    })
    const second = node('single_texts', 'Notes', layout, {
      slot: 'main',
      position: 1,
      data: { html: '<p>Second</p>' },
    })
    const first = node('single_texts', 'Notes', layout, {
      slot: 'main',
      position: 0,
      data: { html: '<p>First</p>' },
    })
    const result = renderContent([aside, second, root, first, layout])
    expect(result.markdown).toBe(
      '**Notes**\nFirst\n\n**Notes**\nSecond\n\n**Safety Considerations**\nWear helmets',
    )
    expect(result.notShown).toEqual([])
  })

  it('leaves out empty texts, storyboards and unchecked selections', () => {
    const root = columnRoot()
    const nodes = [
      root,
      node('single_texts', 'Notes', root, { data: { html: '' } }),
      node('storyboards', 'Storyboard', root, {
        data: { sections: { a: { column1: '', column2Html: '', column3: '', position: 0 } } },
      }),
      node('multi_selects', 'SafetyConsiderations', root, {
        data: { options: { security: { checked: false } } },
      }),
    ]
    expect(renderContent(nodes).markdown).toBe('')
  })

  it('renders the storyboard sorted by position and the checked options', () => {
    const root = columnRoot()
    const nodes = [
      root,
      node('storyboards', 'Storyboard', root, {
        data: {
          sections: {
            b: { column1: '10 min', column2Html: '<p>Game</p>', column3: 'Luke', position: 1 },
            a: { column1: '5 min', column2Html: '<p>Welcome</p>', column3: '', position: 0 },
          },
        },
      }),
      node('multi_selects', 'SafetyConsiderations', root, {
        position: 1,
        data: { options: { security: { checked: true }, outdoorTechnique: { checked: false } } },
      }),
    ]
    expect(renderContent(nodes).markdown).toBe(
      '**Storyboard** (time, program, responsible)\n- **5 min** Welcome\n- **10 min** Game (Luke)\n\n**Safety Considerations**\nsecurity',
    )
  })

  it('lists material with quantity, unit and list name', () => {
    const root = columnRoot()
    const material = node('material_nodes', 'Material', root, {
      _embedded: {
        materialItems: [
          {
            id: 'm1',
            article: 'Rope',
            quantity: 2,
            unit: 'm',
            _links: { materialList: { href: '/api/material_lists/l1' } },
          },
          { id: 'm2', article: 'Ball', quantity: null, unit: null, _links: {} },
        ],
      },
    })
    const lists = new Map([['/api/material_lists/l1', 'Sport']])
    expect(renderContent([root, material], lists).markdown).toBe(
      '**Material**\n- 2 m Rope (Sport)\n- Ball',
    )
  })

  it('names content types it cannot render', () => {
    const root = columnRoot()
    const result = renderContent([root, node('checklist_nodes', 'Checklist', root)])
    expect(result.markdown).toBe('')
    expect(result.notShown).toEqual(['Checklist'])
  })

  it('handles an empty tree', () => {
    expect(renderContent([])).toEqual({ markdown: '', notShown: [] })
  })

  describe('checklists', () => {
    const list = {
      id: 'l1',
      name: 'Ausbildungsziele',
      _links: { self: { href: '/api/checklists/l1' } },
    } as Checklist
    const item = (id: string, text: string, position: number, ...nodes: string[]): ChecklistItem =>
      ({
        id,
        text,
        position,
        _links: {
          checklist: { href: '/api/checklists/l1' },
          checklistNodes: nodes.map((href) => ({ href })),
        },
      }) as unknown as ChecklistItem

    it('groups the ticked items per block in item order', () => {
      const map = checklistsByNode(
        [
          item('i2', 'Second', 2, '/n/1'),
          item('i1', 'First', 1, '/n/1', '/n/2'),
          item('i3', 'x', 3),
        ],
        [list],
      )
      expect(map.get('/n/1')).toEqual([{ name: 'Ausbildungsziele', items: ['First', 'Second'] }])
      expect(map.get('/n/2')).toEqual([{ name: 'Ausbildungsziele', items: ['First'] }])
    })

    it('renders a checklist block with its items when the items are given', () => {
      const root = columnRoot()
      const block = node('checklist_nodes', 'Checklist', root)
      const groups = new Map([[selfOf(block), [{ name: 'Ausbildungsziele', items: ['A', 'B'] }]]])
      const result = renderContent([root, block], undefined, groups)
      expect(result.markdown).toBe('**Checklist: Ausbildungsziele**\n- A\n- B')
      expect(result.notShown).toEqual([])
    })

    it('leaves out a checklist block without ticked items', () => {
      const root = columnRoot()
      const result = renderContent(
        [root, node('checklist_nodes', 'Checklist', root)],
        undefined,
        new Map(),
      )
      expect(result).toEqual({ markdown: '', notShown: [] })
    })
  })
})
