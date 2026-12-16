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
  addressName?: string | null
  addressStreet?: string | null
  addressZipcode?: string | null
  addressCity?: string | null
  organizer?: string | null
  kind?: string | null
  coachName?: string | null
  courseNumber?: string | null
  courseKind?: string | null
  trainingAdvisorName?: string | null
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

export interface DayResponsible extends HalResource {
  id: string
}

/** Embeds `dayResponsibles` (each links `campCollaboration`). `start` is an ISO date-time. */
export interface Day extends HalResource {
  id: string
  /** Day number within its period, starting at 1. */
  number: number
  start: string
  end: string
}

/** Embeds `scheduleEntries`, `activityResponsibles` and `progressLabel`; links `category`, `rootContentNode`. */
export interface Activity extends HalResource {
  id: string
  title: string
  location: string
}

/** One node of an activity's content tree. Links `parent` (absent on the root). */
export interface ContentNode extends HalResource {
  id: string
  /** e.g. `SingleText`, `Storyboard`, `ColumnLayout` */
  contentTypeName: string
  slot: string | null
  position: number
  instanceName: string | null
  /** Shape depends on `contentTypeName`; validated server-side by a JSON schema. */
  data: Record<string, unknown> | null
}

/** Embedded in material nodes; links `materialList`. */
export interface MaterialItem extends HalResource {
  id: string
  article: string | null
  quantity: number | null
  unit: string | null
}

export interface MaterialList extends HalResource {
  id: string
  name: string | null
  itemCount?: number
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

export interface Checklist extends HalResource {
  id: string
  name: string
}

/** Links `checklist`, `parent` and `checklistNodes` (the content nodes the item is ticked in). */
export interface ChecklistItem extends HalResource {
  id: string
  text: string
}

/**
 * A comment on an activity. Links `activity`, `author` (a camp collaboration) and `parent` (set on
 * replies); `resolvedAt` is set when it was marked as resolved.
 */
export interface Comment extends HalResource {
  id: string
  textHtml: string
  authorDisplayName: string | null
  createTime: string
  resolvedAt: string | null
}
