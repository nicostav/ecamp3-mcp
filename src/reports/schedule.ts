import type { ActivityInfo } from '../tools/activities.js'

export interface ScheduleSlot {
  /** `HH:mm`; the end carries its date (`YYYY-MM-DD HH:mm`) when it is on another day. */
  start: string
  end: string
  title: string
  number?: string
  category?: string
  location?: string
  progress?: string
  responsible?: string[]
}

export interface ScheduleDay {
  date: string
  slots: ScheduleSlot[]
}

/**
 * Pure: the programme as a timeline per day, one entry per time slot (an activity with several
 * slots appears once per slot). A slot belongs to the day it starts on. `date` (YYYY-MM-DD) limits
 * the result to one day.
 */
export function dailySchedule(activities: readonly ActivityInfo[], date?: string): ScheduleDay[] {
  const days = new Map<string, { sortKey: string; slot: ScheduleSlot }[]>()
  for (const a of activities) {
    for (const s of a.schedule) {
      const day = s.start.slice(0, 10)
      if (date && day !== date) continue
      const slots = days.get(day) ?? []
      slots.push({
        sortKey: `${s.start}\u0000${s.end}\u0000${a.title}`,
        slot: {
          start: s.start.slice(11),
          end: s.end.slice(0, 10) === day ? s.end.slice(11) : s.end,
          title: a.title,
          ...(s.number ? { number: s.number } : {}),
          ...(a.category ? { category: `${a.category.short} ${a.category.name}` } : {}),
          ...(a.location ? { location: a.location } : {}),
          ...(a.progress ? { progress: a.progress } : {}),
          ...(a.responsible.length ? { responsible: a.responsible } : {}),
        },
      })
      days.set(day, slots)
    }
  }
  return [...days.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, slots]) => ({
      date: day,
      slots: slots.sort((a, b) => a.sortKey.localeCompare(b.sortKey)).map((entry) => entry.slot),
    }))
}
