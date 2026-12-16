import { describe, expect, it } from 'vitest'
import type { ContentNode } from '../../src/client/types.js'
import {
  placement,
  resolveSection,
  storyboardRows,
  textSections,
} from '../../src/tools/content-write.js'

const node = (
  kind: string,
  id: string,
  extra: Partial<ContentNode> & { parent?: string } = {},
): ContentNode => {
  const { parent, ...rest } = extra
  return {
    id,
    contentTypeName: 'Notes',
    slot: null,
    position: 0,
    instanceName: null,
    data: null,
    _links: {
      self: { href: `/api/content_node/${kind}/${id}` },
      ...(parent ? { parent: { href: parent } } : {}),
    },
    ...rest,
  } as ContentNode
}

const root = node('column_layouts', 'root', { data: { columns: [{ slot: '1', width: 12 }] } })
const rootHref = '/api/content_node/column_layouts/root'

describe('placement', () => {
  it('uses the first slot of the root layout, after what is there', () => {
    const nodes = [
      root,
      node('single_texts', 'a', { parent: rootHref, slot: '1', position: 0 }),
      node('single_texts', 'b', { parent: rootHref, slot: '1', position: 3 }),
    ]
    expect(placement(nodes)).toEqual({ parent: rootHref, slot: '1', position: 4 })
  })

  it('prefers the main slot of a responsive layout', () => {
    const layout = node('responsive_layouts', 'r', {
      parent: rootHref,
      slot: '1',
      data: { items: [{ slot: 'main' }, { slot: 'aside-top' }] },
    })
    const nodes = [
      root,
      layout,
      node('storyboards', 's', {
        parent: '/api/content_node/responsive_layouts/r',
        slot: 'main',
        position: 0,
      }),
    ]
    expect(placement(nodes)).toEqual({
      parent: '/api/content_node/responsive_layouts/r',
      slot: 'main',
      position: 1,
    })
  })
})

describe('text blocks', () => {
  const nodes = [
    node('single_texts', 'a', { contentTypeName: 'Notes' }),
    node('single_texts', 'b', { contentTypeName: 'Storycontext' }),
    node('single_texts', 'c', { contentTypeName: 'Notes', instanceName: 'Ablauf' }),
    node('storyboards', 'd'),
  ]
  const sections = textSections(nodes)

  it('lists text blocks only, named by their name or type', () => {
    expect(sections.map((s) => s.label)).toEqual(['Notes', 'Storycontext', 'Ablauf'])
  })

  it('finds a block by name, also in part', () => {
    expect(resolveSection('ablauf', sections).node.id).toBe('c')
    expect(resolveSection('story', sections).node.id).toBe('b')
    expect(() => resolveSection('zzz', sections)).toThrow(/Text blocks/)
  })
})

describe('storyboardRows', () => {
  it('orders rows by position', () => {
    const board = node('storyboards', 's', {
      data: {
        sections: {
          x: { column1: '10:00', column2Html: '<p>b</p>', column3: '', position: 1 },
          y: { column1: '09:00', column2Html: '<p>a</p>', column3: 'Anna', position: 0 },
        },
      },
    })
    expect(storyboardRows(board).map((r) => [r.id, r.time, r.responsible])).toEqual([
      ['y', '09:00', 'Anna'],
      ['x', '10:00', ''],
    ])
  })
})
