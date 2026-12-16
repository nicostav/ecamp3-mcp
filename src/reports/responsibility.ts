import type { ActivityInfo } from '../tools/activities.js'

export interface PersonReport {
  person: string
  activities: number
  hours: number
  byCategory: Record<string, number>
  list: { title: string; start?: string }[]
}

export interface ResponsibilityReport {
  people: PersonReport[]
  /** Members of the camp without any activity. */
  withoutActivities: string[]
  /** Activities nobody is responsible for. */
  unassigned: { activities: number; hours: number; titles: string[] }
}

const hours = (minutes: number): number => Math.round((minutes / 60) * 10) / 10
const minutesOf = (a: ActivityInfo): number => a.schedule.reduce((sum, s) => sum + s.minutes, 0)
const categoryName = (a: ActivityInfo): string =>
  a.category ? `${a.category.short} ${a.category.name}` : '(no category)'

/**
 * Pure: activities and programme hours per responsible person. The hours of an activity count in
 * full for every responsible person. `filter` keeps only people whose name contains it.
 */
export function responsibilityReport(
  activities: readonly ActivityInfo[],
  members: readonly string[],
  filter?: string,
): ResponsibilityReport {
  const wanted = filter?.trim().toLowerCase()
  const matches = (name: string): boolean => !wanted || name.toLowerCase().includes(wanted)

  const byPerson = new Map<string, ActivityInfo[]>()
  for (const a of activities) {
    for (const name of a.responsible) byPerson.set(name, [...(byPerson.get(name) ?? []), a])
  }

  const people = [...byPerson.entries()]
    .filter(([name]) => matches(name))
    .map(([person, own]): PersonReport => {
      const perCategory = new Map<string, number>()
      for (const a of own) {
        perCategory.set(categoryName(a), (perCategory.get(categoryName(a)) ?? 0) + minutesOf(a))
      }
      return {
        person,
        activities: own.length,
        hours: hours(own.reduce((sum, a) => sum + minutesOf(a), 0)),
        byCategory: Object.fromEntries(
          [...perCategory.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([name, minutes]) => [name, hours(minutes)]),
        ),
        list: own.map((a) => ({
          title: a.title,
          ...(a.schedule[0] ? { start: a.schedule[0].start } : {}),
        })),
      }
    })
    .sort(
      (a, b) =>
        b.hours - a.hours || b.activities - a.activities || a.person.localeCompare(b.person),
    )

  const unassigned = activities.filter((a) => a.responsible.length === 0)
  return {
    people,
    withoutActivities: [...new Set(members)]
      .filter((name) => !byPerson.has(name) && matches(name))
      .sort((a, b) => a.localeCompare(b)),
    unassigned: {
      activities: unassigned.length,
      hours: hours(unassigned.reduce((sum, a) => sum + minutesOf(a), 0)),
      titles: unassigned.map((a) => a.title),
    },
  }
}
