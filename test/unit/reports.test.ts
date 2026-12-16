import { describe, expect, it } from 'vitest'
import { programStats } from '../../src/reports/program.js'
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
