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
