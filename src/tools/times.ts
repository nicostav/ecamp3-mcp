/** A point in time as eCamp shows it: a day and a wall-clock time, without time zone. */
export interface Moment {
  /** `YYYY-MM-DD` */
  date: string
  /** `HH:MM` */
  time: string
}

const two = (n: number | string): string => String(n).padStart(2, '0')

const validDate = (y: number, m: number, d: number): string | undefined => {
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
    ? `${y}-${two(m)}-${two(d)}`
    : undefined
}

/** Pure: `HH:MM` from `9:30`, `09:30` or `9.30`; `undefined` when it is not a time of day. */
export function parseTime(input: string): string | undefined {
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(input.trim())
  if (!m) return undefined
  const [h, min] = [Number(m[1]), Number(m[2])]
  return h < 24 && min < 60 ? `${two(h)}:${two(min)}` : undefined
}

/** Pure: a day and time from `2027-07-12T09:30`, `2027-07-12 09:30` or `12.07.2027 09:30`. */
export function parseMoment(input: string): Moment | undefined {
  const v = input.trim()
  const clock = '(\\d{1,2}[:.]\\d{2})(?::\\d{2})?(?:Z|[+-]\\d{2}:\\d{2})?'
  const iso = new RegExp(`^(\\d{4})-(\\d{2})-(\\d{2})[T ]+${clock}$`).exec(v)
  const eu = new RegExp(`^(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4})[ T,]+${clock}$`).exec(v)
  const date = iso
    ? validDate(Number(iso[1]), Number(iso[2]), Number(iso[3]))
    : eu
      ? validDate(Number(eu[3]), Number(eu[2]), Number(eu[1]))
      : undefined
  const time = parseTime((iso ?? eu)?.[4] ?? '')
  return date && time ? { date, time } : undefined
}

/** Pure: the value eCamp stores for a schedule entry, e.g. `2027-07-12T09:30:00+00:00`. */
export const entryTime = (m: Moment): string => `${m.date}T${m.time}:00+00:00`

/** Pure: the day and time of an eCamp date-time, shown as written (no time zone conversion). */
export const momentOf = (iso: string): Moment => ({
  date: iso.slice(0, 10),
  time: iso.slice(11, 16),
})

/** Pure: `12.07.2027 09:30`. */
export const showMoment = (m: Moment): string =>
  `${m.date.slice(8, 10)}.${m.date.slice(5, 7)}.${m.date.slice(0, 4)} ${m.time}`

/** Pure: minutes from the start to the end. */
export const minutesBetween = (start: Moment, end: Moment): number =>
  Math.round(
    (Date.parse(`${end.date}T${end.time}:00Z`) - Date.parse(`${start.date}T${start.time}:00Z`)) /
      60000,
  )

/**
 * Pure: the end of a time slot. It may be a full date and time, or only a time of day, which
 * then means the same day as the start. `undefined` when it cannot be read.
 */
export function parseEnd(input: string, start: Moment): Moment | undefined {
  const time = parseTime(input)
  return time ? { date: start.date, time } : parseMoment(input)
}
