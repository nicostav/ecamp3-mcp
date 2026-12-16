import type { ActivityInfo } from '../tools/activities.js'

export const CONFLICT_CHECKS = [
  'person double-booked',
  'location double-booked',
  'outside period',
] as const
export type ConflictCheck = (typeof CONFLICT_CHECKS)[number]

interface SlotRef {
  title: string
  start: string
  end: string
}

export interface Conflict {
  type: ConflictCheck
  /** The person or location that is booked twice; absent for `outside period`. */
  who?: string
  first: SlotRef
  second?: SlotRef
}

interface Slot extends SlotRef {
  activity: ActivityInfo
}

const norm = (value: string): string => value.trim().toLowerCase()
/** Times are `YYYY-MM-DD HH:mm`, so strings compare in time order. */
const overlaps = (a: SlotRef, b: SlotRef): boolean => a.start < b.end && b.start < a.end

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

/**
 * Pure: scheduling conflicts. Two slots conflict when they overlap (touching ends do not) and
 * belong to different activities. `periods` are `YYYY-MM-DD` dates (the last day is included).
 */
export function findConflicts(
  activities: readonly ActivityInfo[],
  periods: readonly { start: string; end: string }[],
  checks: readonly ConflictCheck[] = CONFLICT_CHECKS,
): Conflict[] {
  const slots: Slot[] = activities.flatMap((activity) =>
    activity.schedule.map((s) => ({ title: activity.title, start: s.start, end: s.end, activity })),
  )
  const ref = (s: Slot): SlotRef => ({ title: s.title, start: s.start, end: s.end })
  const found: Conflict[] = []

  const bookedTwice = (type: ConflictCheck, keysOf: (a: ActivityInfo) => string[]) => {
    const byKey = new Map<string, { label: string; slots: Slot[] }>()
    for (const slot of slots) {
      for (const label of keysOf(slot.activity)) {
        const entry = byKey.get(norm(label)) ?? { label, slots: [] }
        entry.slots.push(slot)
        byKey.set(norm(label), entry)
      }
    }
    for (const { label, slots: own } of byKey.values()) {
      const sorted = [...own].sort((a, b) => a.start.localeCompare(b.start))
      for (let i = 0; i < sorted.length; i++) {
        for (let j = i + 1; j < sorted.length; j++) {
          const a = sorted[i]!
          const b = sorted[j]!
          if (b.start >= a.end) break
          if (a.activity !== b.activity && overlaps(a, b)) {
            found.push({ type, who: label, first: ref(a), second: ref(b) })
          }
        }
      }
    }
  }

  if (checks.includes('person double-booked')) {
    bookedTwice('person double-booked', (a) => a.responsible)
  }
  if (checks.includes('location double-booked')) {
    bookedTwice('location double-booked', (a) => (a.location.trim() ? [a.location.trim()] : []))
  }
  if (checks.includes('outside period') && periods.length) {
    for (const slot of slots) {
      const inside = periods.some(
        (p) => slot.start.slice(0, 10) >= p.start && slot.end <= `${nextDay(p.end)} 00:00`,
      )
      if (!inside) found.push({ type: 'outside period', first: ref(slot) })
    }
  }

  return found.sort(
    (a, b) =>
      a.type.localeCompare(b.type) ||
      (a.who ?? '').localeCompare(b.who ?? '') ||
      a.first.start.localeCompare(b.first.start) ||
      a.first.title.localeCompare(b.first.title),
  )
}
