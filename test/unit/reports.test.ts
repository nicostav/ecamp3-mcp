import { describe, expect, it } from 'vitest'
import { findIncomplete } from '../../src/reports/incomplete.js'
import { findConflicts } from '../../src/reports/conflicts.js'
import { dayResponsibles } from '../../src/reports/days.js'
import { materialSummary } from '../../src/reports/material.js'
import { checklistCoverage } from '../../src/reports/checklists.js'
import { searchActivities, type SearchEntry } from '../../src/reports/search.js'
import { dailySchedule } from '../../src/reports/schedule.js'
import type { Day, MaterialItem } from '../../src/client/types.js'
import { programStats } from '../../src/reports/program.js'
import { responsibilityReport } from '../../src/reports/responsibility.js'
import type { ActivityInfo } from '../../src/tools/activities.js'

const act = (
  title: string,
  category: [string, string] | null,
  slots: [string, string][],
): ActivityInfo => ({
  id: 'a',
  title,
  location: '',
  category: category ? { short: category[0], name: category[1] } : null,
  progress: null,
  schedule: slots.map(([start, end]) => ({
    id: 's',
    number: '1.1',
    start,
    end,
    minutes: (Date.parse(end) - Date.parse(start)) / 60000,
  })),
  responsible: [],
  responsibleEntries: [],
  root: undefined,
  iri: undefined,
})

const activities = [
  act('Game', ['LS', 'Lagersport'], [['2027-07-12 09:00', '2027-07-12 11:00']]),
  act('Lunch', ['ES', 'Essen'], [['2027-07-12 12:00', '2027-07-12 13:00']]),
  act(
    'Hike',
    ['LS', 'Lagersport'],
    [
      ['2027-07-13 09:00', '2027-07-13 12:00'],
      ['2027-07-13 14:00', '2027-07-13 15:30'],
    ],
  ),
  act('Idea', ['LS', 'Lagersport'], []),
  act('Other', null, [['2027-07-13 20:00', '2027-07-13 21:00']]),
]

describe('programStats', () => {
  it('sums hours per category with shares, sorted by hours', () => {
    const stats = programStats(activities)
    expect(stats.totalHours).toBe(8.5)
    expect(stats.activities).toBe(4)
    expect(stats.withoutSchedule).toBe(1)
    expect(stats.byCategory).toEqual([
      { category: 'LS Lagersport', activities: 2, hours: 6.5, share: 76 },
      { category: '(no category)', activities: 1, hours: 1, share: 12 },
      { category: 'ES Essen', activities: 1, hours: 1, share: 12 },
    ])
  })

  it('sums hours per day and category', () => {
    expect(programStats(activities).byDay).toEqual([
      { date: '2027-07-12', hours: 3, byCategory: { 'ES Essen': 1, 'LS Lagersport': 2 } },
      { date: '2027-07-13', hours: 5.5, byCategory: { '(no category)': 1, 'LS Lagersport': 4.5 } },
    ])
  })

  it('limits the days with from and to', () => {
    const stats = programStats(activities, { from: '2027-07-13' })
    expect(stats.totalHours).toBe(5.5)
    expect(stats.byDay.map((d) => d.date)).toEqual(['2027-07-13'])
    expect(programStats(activities, { to: '2027-07-12' }).activities).toBe(2)
  })

  it('handles no activities', () => {
    expect(programStats([])).toEqual({
      totalHours: 0,
      activities: 0,
      withoutSchedule: 0,
      byCategory: [],
      byDay: [],
    })
  })
})

describe('responsibilityReport', () => {
  const withPeople = (a: ActivityInfo, ...people: string[]): ActivityInfo => ({
    ...a,
    responsible: people,
  })
  const [game, lunch, hike, idea, other] = activities as [
    ActivityInfo,
    ActivityInfo,
    ActivityInfo,
    ActivityInfo,
    ActivityInfo,
  ]
  const assigned = [
    withPeople(game, 'Anna', 'Ben'),
    withPeople(lunch, 'Ben'),
    withPeople(hike, 'Anna'),
    idea,
    other,
  ]

  it('counts activities and hours per person, most hours first', () => {
    const report = responsibilityReport(assigned, ['Anna', 'Ben', 'Cleo'])
    expect(report.people.map((p) => [p.person, p.activities, p.hours])).toEqual([
      ['Anna', 2, 6.5],
      ['Ben', 2, 3],
    ])
    expect(report.people[0]?.byCategory).toEqual({ 'LS Lagersport': 6.5 })
    expect(report.people[1]?.list).toEqual([
      { title: 'Game', start: '2027-07-12 09:00' },
      { title: 'Lunch', start: '2027-07-12 12:00' },
    ])
  })

  it('lists members without activities and unassigned activities', () => {
    const report = responsibilityReport(assigned, ['Anna', 'Ben', 'Cleo'])
    expect(report.withoutActivities).toEqual(['Cleo'])
    expect(report.unassigned).toEqual({ activities: 2, hours: 1, titles: ['Idea', 'Other'] })
  })

  it('filters people by part of a name, case-insensitive', () => {
    const report = responsibilityReport(assigned, ['Anna', 'Ben', 'Cleo'], 'an')
    expect(report.people.map((p) => p.person)).toEqual(['Anna'])
    expect(report.withoutActivities).toEqual([])
  })
})

describe('findIncomplete', () => {
  const withInfo = (a: ActivityInfo, patch: Partial<ActivityInfo>): ActivityInfo => ({
    ...a,
    ...patch,
  })
  const [game, lunch, hike, idea] = activities as [
    ActivityInfo,
    ActivityInfo,
    ActivityInfo,
    ActivityInfo,
  ]
  const list = [
    withInfo(game, { responsible: ['Anna'], root: 'r1', progress: 'Done' }),
    withInfo(lunch, { root: 'r2', progress: 'Draft' }),
    withInfo(hike, { responsible: ['Ben'], root: 'r3' }),
    withInfo(idea, { root: 'r4' }),
  ]
  const content = new Map([
    ['r1', true],
    ['r2', true],
    ['r3', false],
    ['r4', true],
  ])

  it('flags what each activity misses', () => {
    expect(findIncomplete(list, content).map((i) => [i.title, i.missing])).toEqual([
      ['Lunch', ['no responsible']],
      ['Hike', ['no content']],
      ['Idea', ['no responsible', 'no time slot']],
    ])
  })

  it('limits the checks', () => {
    const found = findIncomplete(list, content, { checks: ['no content'] })
    expect(found.map((i) => i.title)).toEqual(['Hike'])
  })

  it('filters by progress label, or none', () => {
    expect(findIncomplete(list, content, { progress: 'draft' }).map((i) => i.title)).toEqual([
      'Lunch',
    ])
    expect(findIncomplete(list, content, { progress: 'none' }).map((i) => i.title)).toEqual([
      'Hike',
      'Idea',
    ])
  })

  it('does not flag content when it is unknown', () => {
    expect(findIncomplete([list[2]!], new Map())).toEqual([])
  })
})

describe('materialSummary', () => {
  const item = (
    article: string | null,
    quantity: number | null,
    unit: string | null,
    list: string | null,
    node: string | null,
  ): MaterialItem =>
    ({
      id: article ?? 'x',
      article,
      quantity,
      unit,
      _links: {
        materialList: list ? { href: `/api/material_lists/${list}` } : null,
        materialNode: node ? { href: `/api/content_node/material_nodes/${node}` } : null,
      },
    }) as unknown as MaterialItem
  const lists = new Map([
    ['/api/material_lists/coop', 'Coop'],
    ['/api/material_lists/bau', 'Baumarkt'],
  ])
  const nodes = new Map([
    ['/api/content_node/material_nodes/n1', 'Game'],
    ['/api/content_node/material_nodes/n2', 'Lunch'],
  ])
  const items = [
    item('Pizza', 5, 'Stück', 'coop', 'n2'),
    item('pizza ', 3, 'stück', 'coop', 'n1'),
    item('Pizza', 2, 'kg', 'coop', null),
    item('Seil', 1, null, 'bau', 'n1'),
    item('Seil', null, null, 'bau', 'n2'),
    item('  ', 4, null, 'bau', null),
    item(null, 4, null, null, null),
  ]

  it('adds up per article and unit and names lists and activities', () => {
    const { rows, entries } = materialSummary(items, lists, nodes)
    expect(entries).toBe(5)
    expect(rows).toEqual([
      {
        article: 'Pizza',
        unit: 'kg',
        quantity: 2,
        entries: 1,
        lists: ['Coop'],
        activities: [],
      },
      {
        article: 'Pizza',
        unit: 'Stück',
        quantity: 8,
        entries: 2,
        lists: ['Coop'],
        activities: ['Game', 'Lunch'],
      },
      {
        article: 'Seil',
        quantity: 1,
        withoutQuantity: 1,
        entries: 2,
        lists: ['Baumarkt'],
        activities: ['Game', 'Lunch'],
      },
    ])
  })

  it('limits to one list, case-insensitive', () => {
    const { rows, entries } = materialSummary(items, lists, nodes, 'baumarkt')
    expect(entries).toBe(2)
    expect(rows.map((r) => r.article)).toEqual(['Seil'])
  })

  it('handles no material', () => {
    expect(materialSummary([], lists, nodes)).toEqual({ rows: [], entries: 0 })
  })
})

describe('dailySchedule', () => {
  const list = [
    { ...activities[2]!, location: 'Forest', responsible: ['Anna'] },
    activities[0]!,
    activities[1]!,
    activities[3]!,
    act('Night game', ['LS', 'Lagersport'], [['2027-07-13 22:00', '2027-07-14 01:00']]),
  ]

  it('orders the slots of each day by time, one entry per slot', () => {
    const days = dailySchedule(list)
    expect(days.map((d) => [d.date, d.slots.map((s) => `${s.start} ${s.title}`)])).toEqual([
      ['2027-07-12', ['09:00 Game', '12:00 Lunch']],
      ['2027-07-13', ['09:00 Hike', '14:00 Hike', '22:00 Night game']],
    ])
  })

  it('keeps the date of an end on another day and leaves out empty fields', () => {
    const [, second] = dailySchedule(list)
    expect(second?.slots[0]).toEqual({
      start: '09:00',
      end: '12:00',
      title: 'Hike',
      number: '1.1',
      category: 'LS Lagersport',
      location: 'Forest',
      responsible: ['Anna'],
    })
    expect(second?.slots[2]?.end).toBe('2027-07-14 01:00')
  })

  it('limits to one day and skips activities without time slot', () => {
    expect(dailySchedule(list, '2027-07-12').map((d) => d.date)).toEqual(['2027-07-12'])
    expect(dailySchedule(list, '2030-01-01')).toEqual([])
  })
})

describe('findConflicts', () => {
  const periods = [{ start: '2027-07-12', end: '2027-07-13' }]
  const who = (a: ActivityInfo, location: string, ...people: string[]): ActivityInfo => ({
    ...a,
    location,
    responsible: people,
  })
  const slot = (title: string, start: string, end: string, location: string, ...people: string[]) =>
    who(act(title, null, [[start, end]]), location, ...people)

  it('finds a person responsible for overlapping activities', () => {
    const found = findConflicts(
      [
        slot('A', '2027-07-12 09:00', '2027-07-12 11:00', '', 'Anna', 'Ben'),
        slot('B', '2027-07-12 10:00', '2027-07-12 12:00', '', 'anna'),
        slot('C', '2027-07-12 11:00', '2027-07-12 12:00', '', 'Ben'),
      ],
      periods,
    )
    expect(found).toEqual([
      {
        type: 'person double-booked',
        who: 'Anna',
        first: { title: 'A', start: '2027-07-12 09:00', end: '2027-07-12 11:00' },
        second: { title: 'B', start: '2027-07-12 10:00', end: '2027-07-12 12:00' },
      },
    ])
  })

  it('finds a location used twice at the same time, ignoring empty locations', () => {
    const found = findConflicts(
      [
        slot('A', '2027-07-12 09:00', '2027-07-12 11:00', 'Forest'),
        slot('B', '2027-07-12 10:00', '2027-07-12 12:00', 'forest'),
        slot('C', '2027-07-12 10:00', '2027-07-12 12:00', ''),
        slot('D', '2027-07-12 10:00', '2027-07-12 12:00', ''),
      ],
      periods,
    )
    expect(found.map((c) => [c.type, c.who, c.first.title, c.second?.title])).toEqual([
      ['location double-booked', 'Forest', 'A', 'B'],
    ])
  })

  it('does not report parallel activities of different people or touching slots', () => {
    expect(
      findConflicts(
        [
          slot('A', '2027-07-12 09:00', '2027-07-12 10:00', 'Hall', 'Anna'),
          slot('B', '2027-07-12 10:00', '2027-07-12 11:00', 'Hall', 'Anna'),
          slot('C', '2027-07-12 09:00', '2027-07-12 11:00', 'Field', 'Ben'),
        ],
        periods,
      ),
    ).toEqual([])
  })

  it('finds slots outside the periods; the last day may end at midnight', () => {
    const found = findConflicts(
      [
        slot('Early', '2027-07-11 22:00', '2027-07-11 23:00', ''),
        slot('Night', '2027-07-13 22:00', '2027-07-14 00:00', ''),
        slot('Late', '2027-07-13 23:00', '2027-07-14 01:00', ''),
      ],
      periods,
    )
    expect(found.map((c) => [c.type, c.first.title])).toEqual([
      ['outside period', 'Early'],
      ['outside period', 'Late'],
    ])
  })

  it('limits the checks', () => {
    const list = [slot('Early', '2027-07-11 22:00', '2027-07-11 23:00', '')]
    expect(findConflicts(list, periods, ['person double-booked'])).toEqual([])
  })
})

describe('dayResponsibles', () => {
  const day = (id: string, date: string, number: number, ...collabs: string[]): Day =>
    ({
      id,
      number,
      start: `${date}T00:00:00+00:00`,
      end: `${date}T00:00:00+00:00`,
      _embedded: {
        dayResponsibles: collabs.map((c) => ({
          id: `${id}-${c}`,
          _links: { campCollaboration: { href: `/api/camp_collaborations/${c}` } },
        })),
      },
    }) as unknown as Day
  const names = new Map([
    ['c1', 'Anna'],
    ['c2', 'Ben'],
  ])
  const days = [
    day('d2', '2027-07-13', 2, 'c2', 'c1'),
    day('d1', '2027-07-12', 1, 'c1'),
    day('d3', '2027-07-14', 3),
  ]

  it('lists the responsible people per day in date order', () => {
    expect(dayResponsibles(days, names)).toEqual({
      days: [
        { date: '2027-07-12', day: 1, responsible: ['Anna'] },
        { date: '2027-07-13', day: 2, responsible: ['Anna', 'Ben'] },
        { date: '2027-07-14', day: 3, responsible: [] },
      ],
      withoutResponsible: ['2027-07-14'],
    })
  })

  it('filters by date or person', () => {
    expect(dayResponsibles(days, names, { date: '2027-07-13' }).days).toHaveLength(1)
    const ben = dayResponsibles(days, names, { person: 'BEN' })
    expect(ben.days.map((d) => d.date)).toEqual(['2027-07-13'])
    expect(ben.withoutResponsible).toEqual([])
  })
})

describe('searchActivities', () => {
  const entry = (camp: string, title: string, content: string, location = ''): SearchEntry => ({
    camp,
    activity: {
      ...act(title, ['LS', 'Lagersport'], [['2027-07-12 09:00', '2027-07-12 10:00']]),
      location,
    },
    content,
  })
  const entries = [
    entry('Sola 2025', 'Wasserspiele', 'Teams werfen Schwämme.'),
    entry('Sola 2025', 'Abend', 'Ein Nachtgelände-Spiel im Wald, danach Wasser trinken.', 'Wald'),
    entry('Pfila 2023', 'Nachtgelände', 'Ohne Taschenlampen.'),
    entry('Pfila 2023', 'Essen', 'Pasta'),
  ]

  it('finds title, location and content, titles first', () => {
    const { total, hits } = searchActivities(entries, 'nachtgelände')
    expect(total).toBe(2)
    expect(hits.map((h) => [h.camp, h.title, h.foundIn])).toEqual([
      ['Pfila 2023', 'Nachtgelände', ['title']],
      ['Sola 2025', 'Abend', ['content']],
    ])
  })

  it('needs all words, quoted phrases stay together, case-insensitive', () => {
    expect(searchActivities(entries, 'WASSER spiele').hits.map((h) => h.title)).toEqual([
      'Wasserspiele',
    ])
    expect(searchActivities(entries, '"im wald"').hits.map((h) => h.title)).toEqual(['Abend'])
    expect(searchActivities(entries, 'im wald taschenlampen').total).toBe(0)
  })

  it('matches the location and gives a snippet around the match', () => {
    const [hit] = searchActivities(entries, 'wald').hits
    expect(hit?.foundIn).toEqual(['location', 'content'])
    expect(hit?.snippet).toContain('im Wald')
    expect(searchActivities(entries, 'wald').hits[0]?.location).toBe('Wald')
  })

  it('limits the hits but reports the total; empty query finds nothing', () => {
    const many = Array.from({ length: 5 }, (_, i) => entry('C', `Spiel ${i}`, ''))
    expect(searchActivities(many, 'spiel', 2)).toMatchObject({ total: 5 })
    expect(searchActivities(many, 'spiel', 2).hits).toHaveLength(2)
    expect(searchActivities(entries, '  ')).toEqual({ total: 0, hits: [] })
  })
})

describe('checklistCoverage', () => {
  const list = { id: 'l1', name: 'Ziele', _links: { self: { href: '/l/1' } } } as never
  const item = (id: string, text: string, pos: number, nodes: string[], parent?: string) =>
    ({
      id,
      text,
      position: pos,
      _links: {
        self: { href: `/i/${id}` },
        checklist: { href: '/l/1' },
        parent: parent ? { href: `/i/${parent}` } : null,
        children: [],
        checklistNodes: nodes.map((href) => ({ href })),
      },
    }) as never
  const node = (self: string, root: string) =>
    ({ id: self, _links: { self: { href: self }, root: { href: root } } }) as never

  it('lists covering activities and uncovered items', () => {
    const a = {
      ...act('Erste Hilfe', ['LS', 'Sport'], [['2027-07-12 09:00', '2027-07-12 10:00']]),
      root: '/r/1',
      iri: '/a/1',
    }
    const result = checklistCoverage(
      [list],
      [item('x', 'Teamarbeit', 1, ['/n/1']), item('y', 'Recht', 2, [])],
      [node('/n/1', '/r/1')],
      [a],
    )
    expect(result).toEqual([
      {
        checklist: 'Ziele',
        covered: [
          { item: 'Teamarbeit', activities: [{ title: 'Erste Hilfe', start: '2027-07-12 09:00' }] },
        ],
        notCovered: ['Recht'],
      },
    ])
  })

  it('filters by checklist name', () => {
    expect(checklistCoverage([list], [], [], [], 'zzz')).toEqual([])
  })
})
