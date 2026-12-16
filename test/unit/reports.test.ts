import { describe, expect, it } from 'vitest'
import { findIncomplete } from '../../src/reports/incomplete.js'
import { programStats } from '../../src/reports/program.js'
import { responsibilityReport } from '../../src/reports/responsibility.js'
import type { ActivityInfo } from '../../src/tools/activities.js'

const act = (
  title: string,
  category: [string, string] | null,
  slots: [string, string][],
): ActivityInfo => ({
  title,
  location: '',
  category: category ? { short: category[0], name: category[1] } : null,
  progress: null,
  schedule: slots.map(([start, end]) => ({
    number: '1.1',
    start,
    end,
    minutes: (Date.parse(end) - Date.parse(start)) / 60000,
  })),
  responsible: [],
  root: undefined,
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
