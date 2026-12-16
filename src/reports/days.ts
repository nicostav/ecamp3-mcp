import { embeddedMany, iriId, linkHref } from '../client/hal.js'
import type { Day, DayResponsible } from '../client/types.js'

export interface DayView {
  date: string
  /** Day number within its period. */
  day: number
  responsible: string[]
}

export interface DayResponsibles {
  days: DayView[]
  /** Dates of the days that have nobody responsible. */
  withoutResponsible: string[]
}

/**
 * Pure: who is responsible for each day. `names` maps a camp collaboration ID to a display name.
 * `date` (YYYY-MM-DD) keeps one day, `person` (part of a name) keeps only days of matching people.
 */
export function dayResponsibles(
  days: readonly Day[],
  names: ReadonlyMap<string, string>,
  filter: { date?: string; person?: string } = {},
): DayResponsibles {
  const person = filter.person?.trim().toLowerCase()
  const views = days
    .map((d): DayView => ({
      date: d.start.slice(0, 10),
      day: d.number,
      responsible: embeddedMany<DayResponsible>(d, 'dayResponsibles')
        .map((r) => names.get(iriId(linkHref(r, 'campCollaboration') ?? '')))
        .filter((name): name is string => Boolean(name))
        .sort((a, b) => a.localeCompare(b)),
    }))
    .filter((d) => !filter.date || d.date === filter.date)
    .sort((a, b) => a.date.localeCompare(b.date))

  const shown = person
    ? views.filter((d) => d.responsible.some((n) => n.toLowerCase().includes(person)))
    : views
  return {
    days: shown,
    withoutResponsible: person
      ? []
      : views.filter((d) => d.responsible.length === 0).map((d) => d.date),
  }
}
