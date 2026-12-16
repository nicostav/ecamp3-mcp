import type { ActivityInfo } from '../tools/activities.js'

export interface ProgramStats {
  totalHours: number
  activities: number
  /** Activities without a time slot are not counted in any hours. */
  withoutSchedule: number
  byCategory: { category: string; activities: number; hours: number; share: number }[]
  byDay: { date: string; hours: number; byCategory: Record<string, number> }[]
}

const hours = (minutes: number): number => Math.round((minutes / 60) * 10) / 10
const categoryName = (a: ActivityInfo): string =>
  a.category ? `${a.category.short} ${a.category.name}` : '(no category)'

/**
 * Pure: programme time per category and per day. A time slot counts for the day it starts on.
 * Optional `range` limits the report to slots starting between two dates (inclusive, YYYY-MM-DD).
 */
export function programStats(
  activities: readonly ActivityInfo[],
  range?: { from?: string; to?: string },
): ProgramStats {
  const inRange = (start: string): boolean => {
    const day = start.slice(0, 10)
    return (!range?.from || day >= range.from) && (!range?.to || day <= range.to)
  }

  const categories = new Map<string, { activities: Set<ActivityInfo>; minutes: number }>()
  const days = new Map<string, { minutes: number; byCategory: Map<string, number> }>()
  let totalMinutes = 0
  const counted = new Set<ActivityInfo>()

  for (const a of activities) {
    const name = categoryName(a)
    for (const slot of a.schedule) {
      if (!inRange(slot.start)) continue
      counted.add(a)
      totalMinutes += slot.minutes

      const category = categories.get(name) ?? { activities: new Set(), minutes: 0 }
      category.activities.add(a)
      category.minutes += slot.minutes
      categories.set(name, category)

      const date = slot.start.slice(0, 10)
      const day = days.get(date) ?? { minutes: 0, byCategory: new Map() }
      day.minutes += slot.minutes
      day.byCategory.set(name, (day.byCategory.get(name) ?? 0) + slot.minutes)
      days.set(date, day)
    }
  }

  return {
    totalHours: hours(totalMinutes),
    activities: counted.size,
    withoutSchedule: activities.filter((a) => a.schedule.length === 0).length,
    byCategory: [...categories.entries()]
      .map(([category, c]) => ({
        category,
        activities: c.activities.size,
        hours: hours(c.minutes),
        share: totalMinutes ? Math.round((c.minutes / totalMinutes) * 100) : 0,
      }))
      .sort((a, b) => b.hours - a.hours || a.category.localeCompare(b.category)),
    byDay: [...days.entries()]
      .map(([date, d]) => ({
        date,
        hours: hours(d.minutes),
        byCategory: Object.fromEntries(
          [...d.byCategory.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([name, minutes]) => [name, hours(minutes)]),
        ),
      }))
      .sort((a, b) => a.date.localeCompare(b.date)),
  }
}
