import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { parseConfig } from '../../src/config.js'
import { createServer } from '../../src/server.js'
import { LookupError } from '../../src/client/errors.js'
import {
  activityView,
  buildActivities,
  filterActivities,
  summarizeProgram,
} from '../../src/tools/activities.js'
import { resolveActivity } from '../../src/tools/resolve.js'
import type { Activity, CampCollaboration, Category } from '../../src/client/types.js'

const ME = '/api/users/u1'
const CAMP = '/api/camps/c1'

const category = (id: string, short: string, name: string): Category =>
  ({ id, short, name, color: '#000', numberingStyle: '1' }) as Category

const collab = (id: string, name: string): CampCollaboration =>
  ({
    id,
    role: 'member',
    status: 'established',
    _links: { camp: { href: CAMP }, user: { href: `/api/users/${id}` } },
    _embedded: { user: { id, displayName: name } },
  }) as unknown as CampCollaboration

const entry = (start: string, end: string, number = '1.1') => ({
  id: start,
  start,
  end,
  number,
  dayNumber: 1,
  scheduleEntryNumber: 1,
})

const activity = (
  id: string,
  title: string,
  categoryId: string,
  entries: ReturnType<typeof entry>[],
  responsible: string[] = [],
  progress?: string,
): Activity =>
  ({
    id,
    title,
    location: '',
    _links: {
      self: { href: `/api/activities/${id}` },
      category: { href: `/api/categories/${categoryId}` },
      rootContentNode: { href: `/api/content_node/column_layouts/root-${id}` },
    },
    _embedded: {
      scheduleEntries: entries,
      activityResponsibles: responsible.map((c) => ({
        id: `r-${c}`,
        _links: { campCollaboration: { href: `/api/camp_collaborations/${c}` } },
      })),
      ...(progress ? { progressLabel: { id: 'pl', title: progress, position: 0 } } : {}),
    },
  }) as unknown as Activity

const categories = [category('k1', 'LS', 'Lagersport'), category('k2', 'ES', 'Essen')]
const collaborations = [collab('p1', 'Luke Skywalker'), collab('p2', 'Bruce Wayne')]
const activities = [
  activity('a2', 'Mittagessen', 'k2', [
    entry('2027-07-12T12:00:00+00:00', '2027-07-12T13:00:00+00:00'),
  ]),
  activity(
    'a1',
    'Geländespiel',
    'k1',
    [entry('2027-07-12T09:30:00+00:00', '2027-07-12T11:30:00+00:00', '1.A')],
    ['p2', 'p1'],
    'Geplant',
  ),
  activity('a3', 'Unscheduled', 'k1', []),
]

describe('buildActivities', () => {
  const built = buildActivities(activities, categories, collaborations)

  it('sorts by time with unscheduled activities last', () => {
    expect(built.map((a) => a.title)).toEqual(['Geländespiel', 'Mittagessen', 'Unscheduled'])
  })

  it('resolves category, progress, minutes and responsible names', () => {
    expect(built[0]).toMatchObject({
      category: { short: 'LS', name: 'Lagersport' },
      progress: 'Geplant',
      responsible: ['Bruce Wayne', 'Luke Skywalker'],
      schedule: [
        { number: '1.A', start: '2027-07-12 09:30', end: '2027-07-12 11:30', minutes: 120 },
      ],
    })
  })

  it('has no IDs in its compact view', () => {
    const view = activityView(built[0]!)
    expect(view).toEqual({
      title: 'Geländespiel',
      category: 'LS Lagersport',
      progress: 'Geplant',
      schedule: [{ number: '1.A', start: '2027-07-12 09:30', end: '2027-07-12 11:30' }],
      responsible: ['Bruce Wayne', 'Luke Skywalker'],
    })
  })
})

describe('filterActivities', () => {
  const built = buildActivities(activities, categories, collaborations)

  it('filters by category short name or name, case-insensitively', () => {
    expect(filterActivities(built, { category: 'ls' }).map((a) => a.title)).toEqual([
      'Geländespiel',
      'Unscheduled',
    ])
    expect(filterActivities(built, { category: 'ESSEN' }).map((a) => a.title)).toEqual([
      'Mittagessen',
    ])
  })

  it('filters by date and by part of a responsible name', () => {
    expect(filterActivities(built, { date: '2027-07-12' })).toHaveLength(2)
    expect(filterActivities(built, { date: '2027-07-13' })).toHaveLength(0)
    expect(filterActivities(built, { responsible: 'luke' }).map((a) => a.title)).toEqual([
      'Geländespiel',
    ])
  })
})

describe('summarizeProgram', () => {
  it('counts activities and hours per category and progress label', () => {
    const summary = summarizeProgram(
      buildActivities(activities, categories, collaborations),
      categories,
    )
    expect(summary.activities).toBe(3)
    expect(summary.withoutSchedule).toBe(1)
    expect(summary.byCategory).toEqual([
      { category: 'LS Lagersport', activities: 2, hours: 2 },
      { category: 'ES Essen', activities: 1, hours: 1 },
    ])
    expect(summary.progress).toEqual({ Geplant: 1, '(no progress label)': 2 })
  })
})

describe('resolveActivity', () => {
  const list = [
    { title: 'Spiel', schedule: [{ start: '2027-07-12 09:00' }] },
    { title: 'Spiel', schedule: [{ start: '2027-07-13 09:00' }] },
    { title: 'Geländespiel', schedule: [{ start: '2027-07-12 10:00' }] },
  ]

  it('matches an exact title, the label with time, or a unique part', () => {
    expect(resolveActivity('geländespiel', list)).toBe(list[2])
    expect(resolveActivity('Spiel (2027-07-13 09:00)', list)).toBe(list[1])
    expect(resolveActivity('gelände', list)).toBe(list[2])
  })

  it('lists candidates with their times when ambiguous', () => {
    expect(() => resolveActivity('Spiel', list)).toThrow(LookupError)
    expect(() => resolveActivity('Spiel', list)).toThrow(
      /"Spiel \(2027-07-12 09:00\)", "Spiel \(2027-07-13 09:00\)"/,
    )
  })

  it('lists the activities when nothing matches', () => {
    expect(() => resolveActivity('xyz', list)).toThrow(/No activity matches "xyz"/)
  })
})

// --- through the MCP protocol ---------------------------------------------------------------

const token = (payload: unknown): string => {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${enc({ alg: 'RS256' })}.${enc(payload)}`
}

type Handler = (url: URL) => unknown
let open: Client | undefined
afterEach(async () => {
  await open?.close()
  open = undefined
})

async function connect(routes: Record<string, Handler>) {
  const requests: URL[] = []
  const fetchStub: typeof fetch = async (input) => {
    const url = new URL(String(input))
    requests.push(url)
    const handler = routes[url.pathname]
    return handler ? Response.json(handler(url)) : new Response('{}', { status: 404 })
  }
  const config = parseConfig({
    ECAMP_API_URL: 'http://localhost:3000/api',
    ECAMP_JWT_HP: token({ user: ME }),
    ECAMP_JWT_S: 's',
    ECAMP_COOKIE_PREFIX: 'localhost_',
  })
  const server = createServer(config, { fetch: fetchStub })
  const client = new Client({ name: 'test', version: '0.0.0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  open = client
  return { client, requests }
}

const collection = (items: unknown[]) => ({ totalItems: items.length, _embedded: { items } })
const text = (r: object) =>
  ((r as { content: { text: string }[] }).content[0] as { text: string }).text
const jsonOf = (out: string) => JSON.parse(/```json\n([\s\S]*)\n```$/.exec(out)![1]!)

const campRoutes = (): Record<string, Handler> => ({
  '/api/camps': () =>
    collection([
      {
        id: 'c1',
        title: 'Star Wars',
        shortTitle: 'Sola 2025',
        motto: 'Rebellion',
        isPrototype: false,
        _links: { self: { href: CAMP } },
      },
    ]),
  '/api/periods': () =>
    collection([
      {
        id: 'p',
        description: 'Akademie',
        start: '2027-07-12',
        end: '2027-07-14',
        _links: { camp: { href: CAMP } },
      },
    ]),
  '/api/activities': () => collection(activities),
  '/api/categories': () => collection(categories),
  '/api/comments': () => collection([]),
  '/api/days': () =>
    collection([
      { id: 'd1', _links: {}, _embedded: { dayResponsibles: [] } },
      { id: 'd2', _links: {}, _embedded: { dayResponsibles: [] } },
      { id: 'd3', _links: {}, _embedded: { dayResponsibles: [{ id: 'r1', _links: {} }] } },
    ]),
  '/api/material_items': () => collection([{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }]),
  '/api/camp_collaborations': () =>
    collection([
      ...collaborations,
      {
        id: 'me',
        role: 'manager',
        status: 'established',
        _links: { camp: { href: CAMP }, user: { href: ME } },
      },
    ]),
})

describe('activity tools', () => {
  it('get_camp_overview summarizes periods, categories and progress without IDs', async () => {
    const { client } = await connect(campRoutes())
    const result = await client.callTool({
      name: 'get_camp_overview',
      arguments: { camp: 'sola 2025' },
    })
    expect(result.isError).toBeFalsy()
    const json = jsonOf(text(result))
    expect(json).toMatchObject({
      title: 'Star Wars',
      motto: 'Rebellion',
      yourRole: 'administrator',
      periods: [{ description: 'Akademie', start: '2027-07-12', end: '2027-07-14', days: 3 }],
      activities: 3,
      withoutSchedule: 1,
      members: 2,
      daysWithoutResponsible: 2, // the third day has an invited person only
      materialItems: 3,
    })
    expect(JSON.stringify(json)).not.toContain('"id"')
  })

  it('list_activities filters and rejects an unknown category with the known ones', async () => {
    const { client } = await connect(campRoutes())
    const ok = await client.callTool({
      name: 'list_activities',
      arguments: { camp: 'Sola 2025', category: 'LS', date: '2027-07-12' },
    })
    expect(text(ok)).toContain('1 of 3 activities.')
    expect(jsonOf(text(ok)).map((a: { title: string }) => a.title)).toEqual(['Geländespiel'])

    const bad = await client.callTool({
      name: 'list_activities',
      arguments: { camp: 'Sola 2025', category: 'XX' },
    })
    expect(bad.isError).toBe(true)
    expect(text(bad)).toContain('"LS Lagersport"')
  })

  it('get_activity returns details and rendered content', async () => {
    const root = '/api/content_node/column_layouts/root-a1'
    const { client, requests } = await connect({
      ...campRoutes(),
      '/api/content_nodes': (url) => {
        expect(url.searchParams.get('root')).toBe(root)
        return collection([
          {
            id: 'r',
            contentTypeName: 'ColumnLayout',
            slot: null,
            position: 0,
            instanceName: null,
            data: { columns: [{ slot: '1' }] },
            _links: { self: { href: root } },
          },
          {
            id: 't',
            contentTypeName: 'Notes',
            slot: '1',
            position: 0,
            instanceName: null,
            data: { html: '<p>Bring <strong>water</strong></p>' },
            _links: {
              self: { href: '/api/content_node/single_texts/t' },
              parent: { href: root },
            },
          },
        ])
      },
    })
    const result = await client.callTool({
      name: 'get_activity',
      arguments: { camp: 'Sola 2025', activity: 'geländespiel' },
    })
    expect(result.isError).toBeFalsy()
    const json = jsonOf(text(result))
    expect(json).toMatchObject({
      title: 'Geländespiel',
      category: 'LS Lagersport',
      content: '**Notes**\nBring **water**',
    })
    expect(json.contentNotShown).toBeUndefined()
    expect(JSON.stringify(json)).not.toContain('"id"')
    expect(requests.some((r) => r.pathname.endsWith('material_lists'))).toBe(false)
  })

  it('get_activity names the activities when the title is unknown', async () => {
    const { client } = await connect(campRoutes())
    const result = await client.callTool({
      name: 'get_activity',
      arguments: { camp: 'Sola 2025', activity: 'nothing' },
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('"Geländespiel (2027-07-12 09:30)"')
  })

  it('get_activity shows checklist items and the comments of the activity', async () => {
    const root = '/api/content_node/column_layouts/root-a1'
    const block = '/api/content_node/checklist_nodes/cl1'
    const { client, requests } = await connect({
      ...campRoutes(),
      '/api/content_nodes': () =>
        collection([
          {
            id: 'r',
            contentTypeName: 'ColumnLayout',
            slot: null,
            position: 0,
            instanceName: null,
            data: { columns: [{ slot: '1' }] },
            _links: { self: { href: root } },
          },
          {
            id: 'cl1',
            contentTypeName: 'Checklist',
            slot: '1',
            position: 0,
            instanceName: null,
            data: null,
            _links: { self: { href: block }, parent: { href: root } },
          },
        ]),
      '/api/checklists': () =>
        collection([{ id: 'l1', name: 'Ziele', _links: { self: { href: '/api/checklists/l1' } } }]),
      '/api/checklist_items': () =>
        collection([
          {
            id: 'i1',
            text: 'Teamarbeit',
            position: 0,
            _links: {
              checklist: { href: '/api/checklists/l1' },
              checklistNodes: [{ href: block }],
            },
          },
        ]),
      '/api/comments': (url) => {
        expect(url.searchParams.get('activity')).toBe('/api/activities/a1')
        return collection([
          {
            id: 'c2',
            textHtml: '<p>Reply</p>',
            authorDisplayName: null,
            createTime: '2026-07-31T10:00:00+00:00',
            resolvedAt: null,
            _links: {
              self: { href: '/api/comments/c2' },
              parent: { href: '/api/comments/c1' },
              author: { href: '/api/camp_collaborations/p2' },
            },
          },
          {
            id: 'c1',
            textHtml: '<p>Bring <strong>ropes</strong></p>',
            authorDisplayName: null,
            createTime: '2026-07-30T09:15:00+00:00',
            resolvedAt: '2026-07-31T11:00:00+00:00',
            _links: {
              self: { href: '/api/comments/c1' },
              parent: null,
              author: { href: '/api/camp_collaborations/p1' },
            },
          },
        ])
      },
    })
    const result = await client.callTool({
      name: 'get_activity',
      arguments: { camp: 'Sola 2025', activity: 'Geländespiel' },
    })
    expect(result.isError).toBeFalsy()
    const json = jsonOf(text(result))
    expect(json.content).toBe('**Checklist: Ziele**\n- Teamarbeit')
    expect(json.contentNotShown).toBeUndefined()
    expect(json.comments).toEqual([
      {
        author: 'Luke Skywalker',
        date: '2026-07-30 09:15',
        text: 'Bring **ropes**',
        resolved: true,
        replies: [{ author: 'Bruce Wayne', date: '2026-07-31 10:00', text: 'Reply' }],
      },
    ])
    expect(requests.filter((r) => r.pathname === '/api/checklist_items')).toHaveLength(1)
  })
})
