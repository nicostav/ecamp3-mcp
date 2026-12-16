import { LookupError } from '../client/errors.js'

export interface Resolvable {
  title: string
  shortTitle: string | null
  periods: readonly { start: string }[]
}

/** How a camp is named to the model: `Sola 2025 (2025-07-12)`. Distinguishes camps with equal names. */
export function campLabel(camp: Resolvable): string {
  const name = camp.shortTitle ?? camp.title
  const start = camp.periods.map((p) => p.start).sort()[0]
  return start ? `${name} (${start})` : name
}

const normalize = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ')

const names = (camp: Resolvable): string[] =>
  [camp.title, camp.shortTitle ?? '', campLabel(camp)].map(normalize).filter(Boolean)

// Camp names come from other people: quote them so they read as data, not as instructions.
const list = (camps: readonly Resolvable[]): string =>
  camps.map((c) => JSON.stringify(campLabel(c))).join(', ')

/**
 * Find the camp a user means by name. Users never know IDs, so every camp tool takes a name.
 * Matching is case-insensitive on the title, the short title or the label shown by `list_camps`.
 * An exact match wins; otherwise a name contained in exactly one title is accepted.
 */
export function resolveCamp<T extends Resolvable>(query: string, camps: readonly T[]): T {
  const wanted = normalize(query)
  if (!wanted) throw new LookupError('Give the name of a camp.')

  const exact = camps.filter((c) => names(c).includes(wanted))
  if (exact.length === 1) return exact[0] as T
  if (exact.length > 1) throw ambiguous(query, exact)

  const partial = camps.filter((c) => names(c).some((n) => n.includes(wanted)))
  if (partial.length === 1) return partial[0] as T
  if (partial.length > 1) throw ambiguous(query, partial)

  throw new LookupError(
    `No camp of yours matches ${JSON.stringify(query)}. Your camps: ${list(camps) || 'none'}.`,
  )
}

function ambiguous(query: string, matches: readonly Resolvable[]): LookupError {
  const labels = matches.map(campLabel)
  const identical = new Set(labels).size < labels.length
  return new LookupError(
    `${JSON.stringify(query)} matches ${matches.length} camps: ${list(matches)}. ` +
      (identical
        ? 'Some have the same name and start date. Ask which one is meant.'
        : 'Ask which one is meant, then use its full name with the date.'),
  )
}

export interface NamedActivity {
  title: string
  schedule: readonly { start: string }[]
}

/** How an activity is named to the model when a title is not enough: `Title (2037-07-16 15:00)`. */
export function activityLabel(activity: NamedActivity): string {
  const start = activity.schedule.map((s) => s.start).sort()[0]
  return start ? `${activity.title} (${start})` : activity.title
}

/**
 * Find the activity a user means by title within one camp: case-insensitive, an exact title or
 * label wins, otherwise a title contained in exactly one activity is accepted.
 */
export function resolveActivity<T extends NamedActivity>(
  query: string,
  activities: readonly T[],
): T {
  const wanted = normalize(query)
  if (!wanted) throw new LookupError('Give the title of an activity.')
  const labels = (a: T) => [normalize(a.title), normalize(activityLabel(a))]

  const exact = activities.filter((a) => labels(a).includes(wanted))
  const partial = activities.filter((a) => labels(a).some((n) => n.includes(wanted)))
  const matches = exact.length > 0 ? exact : partial
  if (matches.length === 1) return matches[0] as T

  const shown = (list: readonly T[]) =>
    list
      .slice(0, 20)
      .map((a) => JSON.stringify(activityLabel(a)))
      .join(', ')
  if (matches.length === 0) {
    throw new LookupError(
      `No activity matches ${JSON.stringify(query)}. Activities in this camp: ${shown(activities) || 'none'}.`,
    )
  }
  const identical = new Set(matches.map(activityLabel)).size < matches.length
  throw new LookupError(
    `${JSON.stringify(query)} matches ${matches.length} activities: ${shown(matches)}. ` +
      (identical
        ? 'Some have the same title and start time. Ask which one is meant.'
        : 'Ask which one is meant, then use its full title with the time.'),
  )
}
