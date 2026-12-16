// Only the eCamp fields this server uses. The API is not a stable public API (AGENTS.md §9):
// when eCamp renames a field, this is the one place to fix. Field names were checked against a
// local instance's HAL responses.
import type { HalResource } from './hal.js'

export interface Camp extends HalResource {
  id: string
  title: string
  shortTitle: string | null
  motto: string | null
  isPrototype: boolean
}

export interface Period extends HalResource {
  id: string
  description: string | null
  /** ISO date, e.g. `2027-07-12` */
  start: string
  end: string
}

export interface Category extends HalResource {
  id: string
  /** e.g. `LS` */
  short: string
  name: string
  color: string
  numberingStyle: string
}

export interface ProgressLabel extends HalResource {
  id: string
  title: string
  position: number
}

export interface ScheduleEntry extends HalResource {
  id: string
  /** ISO 8601 date-time with offset, e.g. `2037-07-16T15:00:00+00:00` */
  start: string
  end: string
  dayNumber: number
  scheduleEntryNumber: number
  /** Display number, e.g. `3.A` */
  number: string
}

export interface ActivityResponsible extends HalResource {
  id: string
}

export interface Activity extends HalResource {
  id: string
  title: string
  location: string
}

export interface User extends HalResource {
  id: string
  displayName: string
}

/** Embeds `user` (not for invitations to people without an account) and `camp`. */
/** Readable by every logged-in user, filtered by camp. Links to its `user`. */
export interface Profile extends HalResource {
  email: string | null
}

export interface CampCollaboration extends HalResource {
  id: string
  status: 'established' | 'invited' | 'inactive' | string
  role: 'guest' | 'member' | 'manager' | string
  inviteEmail: string | null
  abbreviation: string | null
}
